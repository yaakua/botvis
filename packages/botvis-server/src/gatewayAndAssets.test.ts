// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { SecretAccessDeniedError } from "@botvis/execution";
import { collectAssetsFromAssistantText, syncSavedBotAssetToHub } from "./assetAutoCollect.ts";
import {
  VAULT_GATEWAY_ACCESS_TOKEN_KEY,
  VAULT_GATEWAY_CLI_KEY,
  VAULT_GATEWAY_REFRESH_TOKEN_KEY,
  byokVaultSecretKey,
  resolveCapabilityInvocationParams,
} from "./gatewayAccount.ts";
import { buildMcpConnectorsInventory } from "./mcpConnectors.ts";
import { buildSanitizedBotPack } from "./botPackSanitizer.ts";
import { installBotPack } from "./botPackEngine.ts";
import { listBotvisSecrets, resolveBotvisSecret, saveBotvisSecret } from "./mcpTools.ts";
import { BotvisControlPlane } from "./runtime.ts";
import { resolveRuntimeBotBlueprint } from "./botPackProtection.ts";

const tempDirs: string[] = [];

function createTempControlPlane(options?: {
  gatewayFetch?: typeof fetch;
  gatewayWebUrl?: string;
  gatewayUrl?: string;
  now?: () => Date;
}) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-gw-assets-test-"));
  tempDirs.push(dir);
  return new BotvisControlPlane({
    dataDir: dir,
    gatewayWebUrl: options?.gatewayWebUrl ?? "https://botvis.dev",
    gatewayUrl: options?.gatewayUrl ?? "https://gateway.botvis.dev",
    gatewayFetch: options?.gatewayFetch,
    now: options?.now,
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Botvis Gateway Account, BYOK Dual Mode & Security Isolation", () => {
  it("completes PKCE OAuth exchange, refreshes expired tokens automatically, and isolates tokens from MCP tools", async () => {
    let nowMs = Date.parse("2026-12-22T02:00:00.000Z");
    let capturedCodeChallenge = "";
    let exchangeVerifier = "";
    let refreshCalled = 0;

    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);

      if (url === "https://botvis.dev/api/v1/auth/desktop/exchange") {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          code: string;
          codeVerifier: string;
        };
        exchangeVerifier = body.codeVerifier;
        // Verify PKCE S256 matches
        const computed = NodeCrypto.createHash("sha256")
          .update(body.codeVerifier, "utf8")
          .digest("base64")
          .replace(/\+/g, "-")
          .replace(/\//g, "_")
          .replace(/=+$/g, "");
        expect(computed).toBe(capturedCodeChallenge);
        return new Response(
          JSON.stringify({
            token_type: "Bearer",
            access_token: "bva_initial_token",
            refresh_token: "bvr_initial_refresh",
            expires_in: 600,
            session_id: "sess_desktop_1",
            user: {
              id: "usr_1",
              name: "YangKui",
              email: "yk@botvis.dev",
              avatarUrl: "https://botvis.dev/avatar.png",
            },
          }),
          { status: 200 },
        );
      }

      if (url === "https://botvis.dev/api/v1/auth/desktop/refresh") {
        refreshCalled += 1;
        const body = JSON.parse(String(init?.body ?? "{}")) as { refreshToken: string };
        expect(body.refreshToken).toBe("bvr_initial_refresh");
        return new Response(
          JSON.stringify({
            token_type: "Bearer",
            access_token: "bva_rotated_token",
            refresh_token: "bvr_rotated_refresh",
            expires_in: 1800,
            session_id: "sess_desktop_1",
          }),
          { status: 200 },
        );
      }

      if (url === "https://gateway.botvis.dev/v1/me/wallet") {
        const auth = headers.get("authorization");
        if (auth === "Bearer bva_initial_token" && refreshCalled === 0) {
          return new Response(
            JSON.stringify({
              userId: "usr_1",
              userName: "YangKui",
              sessionId: "sess_desktop_1",
              balanceCredits: 1200,
              frozenCredits: 0,
              lifetimeRecharged: 2000,
              lifetimeSpent: 800,
              dailyLimitCredits: 5000,
              spentTodayCredits: 120,
              sessionSpentTodayCredits: 120,
              updatedAt: new Date(nowMs).toISOString(),
            }),
            { status: 200 },
          );
        }
        expect(auth).toBe("Bearer bva_rotated_token");
        return new Response(
          JSON.stringify({
            userId: "usr_1",
            userName: "YangKui",
            sessionId: "sess_desktop_1",
            balanceCredits: 1180,
            frozenCredits: 0,
            lifetimeRecharged: 2000,
            lifetimeSpent: 820,
            dailyLimitCredits: 5000,
            spentTodayCredits: 140,
            sessionSpentTodayCredits: 140,
            updatedAt: new Date(nowMs).toISOString(),
          }),
          { status: 200 },
        );
      }

      return new Response("Not Found", { status: 404 });
    });

    const cp = createTempControlPlane({
      gatewayFetch: mockFetch,
      now: () => new Date(nowMs),
    });

    try {
      const start = await cp.gateway.startDesktopOAuth({ useLoopbackServer: false });
      const authUrl = new URL(start.authorizeUrl);
      expect(authUrl.origin).toBe("https://botvis.dev");
      expect(authUrl.pathname).toBe("/auth/desktop");
      expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
      capturedCodeChallenge = authUrl.searchParams.get("code_challenge")!;

      const state = await cp.gateway.completeDesktopOAuth({
        callbackUrl: `botvis://auth/callback?code=auth_code_1234567890abcdef&state=${start.state}`,
      });
      expect(exchangeVerifier.length).toBeGreaterThanOrEqual(43);
      expect(state.connected).toBe(true);
      expect(state.user?.name).toBe("YangKui");
      expect(state.wallet?.balanceCredits).toBe(1200);

      // Verify tokens are stored in encrypted vault AND strictly hidden/blocked from MCP tools!
      expect(cp.vault.getSecretMetadata(VAULT_GATEWAY_ACCESS_TOKEN_KEY)).not.toBeNull();
      expect(cp.vault.getSecretMetadata(VAULT_GATEWAY_REFRESH_TOKEN_KEY)).not.toBeNull();

      const caller = {
        threadId: null,
        botId: "bot-default",
        conversationId: "conv-default",
        projectId: null,
        workspaceRoot: null,
        isProjectThread: false,
        parentTaskId: null,
      };
      const listed = listBotvisSecrets(cp, caller);
      expect(listed.secrets.some((s) => s.key.startsWith("botvis/gateway/"))).toBe(false);

      expect(() =>
        resolveBotvisSecret(cp, caller, {
          secretRef: `secret://${VAULT_GATEWAY_ACCESS_TOKEN_KEY}`,
        }),
      ).toThrow(SecretAccessDeniedError);

      expect(() =>
        saveBotvisSecret(cp, caller, {
          key: VAULT_GATEWAY_ACCESS_TOKEN_KEY,
          value: "hijack",
        }),
      ).toThrow(/reserved/i);

      // Advance clock past access token expiry -> refreshWallet auto-rotates tokens
      nowMs += 550 * 1000;
      const refreshed = await cp.gateway.refreshWallet();
      expect(refreshCalled).toBe(1);
      expect(refreshed.wallet?.balanceCredits).toBe(1180);

      // Logout clears vault secrets & session
      const loggedOut = cp.gateway.logout();
      expect(loggedOut.connected).toBe(false);
      expect(cp.vault.getSecretMetadata(VAULT_GATEWAY_ACCESS_TOKEN_KEY)).toBeNull();
      expect(cp.vault.getSecretMetadata(VAULT_GATEWAY_REFRESH_TOKEN_KEY)).toBeNull();
    } finally {
      cp.close();
    }
  });

  it("routes official gateway vs BYOK cleanly, handles 402/502 errors, and auto-archives generated assets", async () => {
    const calledUrls: string[] = [];
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = String(input);
      calledUrls.push(url);
      const headers = new Headers(init?.headers);

      if (url === "https://gateway.botvis.dev/v1/me/wallet") {
        return new Response(
          JSON.stringify({
            userId: "usr_2",
            userName: "Merchant",
            sessionId: "sess_api_1",
            balanceCredits: 500,
            frozenCredits: 0,
            lifetimeRecharged: 500,
            lifetimeSpent: 0,
            dailyLimitCredits: 5000,
            spentTodayCredits: 0,
            sessionSpentTodayCredits: 0,
          }),
          { status: 200 },
        );
      }

      if (url === "https://gateway.botvis.dev/v1/invoke") {
        expect(headers.get("authorization")).toBe("Bearer bvk_live_test_token");
        expect(headers.get("idempotency-key")).toBeTruthy();
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          capability: string;
          params?: { prompt?: string };
        };
        if (body.params?.prompt === "trigger-402") {
          return new Response(
            JSON.stringify({
              error: "Insufficient credits",
              code: "INSUFFICIENT_CREDITS",
              requiredCredits: 600,
              availableCredits: 500,
            }),
            { status: 402 },
          );
        }
        return new Response(
          JSON.stringify({
            requestId: "req_gw_img_1",
            capability: body.capability,
            model: "nano-banana-pro",
            resolution: "1024x1024",
            channelCode: "mcp-primary",
            chargedCredits: 15,
            remainingCredits: 485,
            data: {
              images: [{ b64_json: Buffer.from("fake-png-bytes").toString("base64") }],
            },
          }),
          { status: 200 },
        );
      }

      if (url === "https://byok.example.com/v1/images/generations") {
        expect(headers.get("authorization")).toBe("Bearer sk-byok-secret-999");
        return new Response(
          JSON.stringify({
            data: [{ b64_json: Buffer.from("byok-png-bytes").toString("base64") }],
          }),
          { status: 200 },
        );
      }

      return new Response("Not Found", { status: 404 });
    });

    const cp = createTempControlPlane({ gatewayFetch: mockFetch });
    try {
      await cp.gateway.connectPersonalApiKey("bvk_live_test_token");

      // 1. Official Gateway invocation + auto-registration into Asset Hub
      const gwRes = await cp.gateway.invokeCapability({
        capability: "image.generate",
        botId: "bot-default",
        conversationId: "conv-default",
        messageId: "msg-101",
        params: { prompt: "电商香薰蜡烛主图" },
      });
      expect(gwRes.mode).toBe("gateway");
      expect(gwRes.chargedCredits).toBe(15);
      expect(gwRes.remainingCredits).toBe(485);
      expect(gwRes.registeredAssets).toHaveLength(1);
      expect(gwRes.registeredAssets[0]!.botId).toBe("bot-default");
      expect(gwRes.registeredAssets[0]!.messageId).toBe("msg-101");
      expect(gwRes.registeredAssets[0]!.localPath).toBeTruthy();

      // 2. Friendly 402 insufficient credits hint
      await expect(
        cp.gateway.invokeCapability({
          capability: "image.generate",
          params: { prompt: "trigger-402" },
        }),
      ).rejects.toThrow(/积分余额不足.*botvis\.dev\/credits/);

      // 3. Switch image.generate to BYOK mode -> never calls gateway.botvis.dev!
      cp.gateway.updateCapabilitySlotConfig({
        capability: "image.generate",
        mode: "byok",
        byok: {
          baseUrl: "https://byok.example.com",
          model: "flux-pro",
          authType: "bearer",
          apiKey: "sk-byok-secret-999",
        },
      });
      expect(cp.vault.getSecretMetadata(byokVaultSecretKey("image.generate"))).not.toBeNull();

      const beforeCount = calledUrls.length;
      const byokRes = await cp.gateway.invokeCapability({
        capability: "image.generate",
        botId: "bot-default",
        conversationId: "conv-default",
        parentAssetId: gwRes.registeredAssets[0]!.id,
        params: { prompt: "BYOK 二次微调主图" },
      });
      expect(byokRes.mode).toBe("byok");
      expect(byokRes.chargedCredits).toBe(0);
      expect(byokRes.registeredAssets).toHaveLength(1);
      expect(byokRes.registeredAssets[0]!.parentAssetId).toBe(gwRes.registeredAssets[0]!.id);
      const newUrls = calledUrls.slice(beforeCount);
      expect(newUrls).toEqual(["https://byok.example.com/v1/images/generations"]);
    } finally {
      cp.close();
    }
  });

  it("fetches recent 7-day credit usage from botvis.dev and falls back to gateway /v1/me/usage on 404", async () => {
    const requestedUrls: string[] = [];
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.endsWith("/api/v1/account/wallet") || url.endsWith("/v1/me/wallet")) {
        return new Response(
          JSON.stringify({
            wallet: {
              balanceCredits: 942,
              frozenCredits: 0,
              lifetimeRecharged: 1000,
              lifetimeSpent: 58,
              dailyLimitCredits: 50000,
              spentTodayCredits: 12,
              updatedAt: "2026-12-24T02:00:00Z",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/account/usage")) {
        if (url.includes("category=video")) {
          return new Response(JSON.stringify({ error: "Not implemented" }), { status: 404 });
        }
        return new Response(
          JSON.stringify({
            userId: "u_1",
            since: "2026-12-18T00:00:00Z",
            until: "2026-12-24T02:00:00Z",
            summary: {
              days: 7,
              category: "all",
              totalCreditsSpent: 57.15,
              totalRequests: 2,
              totalInputTokens: 1200,
              totalOutputTokens: 480,
              totalCacheTokens: 300,
              totalTokens: 1980,
              daily: [{ date: "2026-12-24", requests: 2, creditsSpent: 57.15, totalTokens: 1980 }],
            },
            items: [
              {
                id: 101,
                requestId: "req_llm_101",
                category: "llm",
                model: "gpt-5.4-mini",
                billingMode: "token",
                creditsCost: 0.15,
                inputTokens: 1200,
                outputTokens: 480,
                cacheReadTokens: 300,
                cacheCreationTokens: 0,
                totalTokens: 1980,
                imageCount: 0,
                videoCount: 0,
                durationMs: 850,
                createdAt: "2026-12-24T01:55:00Z",
              },
            ],
            pagination: { page: 1, pageSize: 20, total: 2, hasMore: false },
            orders: [
              {
                id: "ord_1",
                productCode: "botvis_credits_10",
                creditsGranted: 1000,
                amountMinor: 1000,
                currency: "CNY",
                status: "paid",
                createdAt: "2026-12-20T01:00:00Z",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/v1/me/usage")) {
        return new Response(
          JSON.stringify({
            userId: "u_1",
            since: "2026-12-18T00:00:00Z",
            until: "2026-12-24T02:00:00Z",
            summary: {
              days: 7,
              category: "video",
              totalCreditsSpent: 250,
              totalRequests: 1,
              totalInputTokens: 0,
              totalOutputTokens: 0,
              totalCacheTokens: 0,
              totalTokens: 0,
              daily: [{ date: "2026-12-24", requests: 1, creditsSpent: 250, totalTokens: 0 }],
            },
            items: [
              {
                id: 202,
                requestId: "req_vid_202",
                category: "video",
                model: "seedance_2.0_fast",
                capabilityCode: "video.generate",
                billingMode: "video",
                creditsCost: 250,
                inputTokens: 0,
                outputTokens: 0,
                cacheReadTokens: 0,
                cacheCreationTokens: 0,
                totalTokens: 0,
                imageCount: 0,
                videoCount: 1,
                videoResolution: "1080p",
                videoDurationSeconds: 5,
                durationMs: 14000,
                createdAt: "2026-12-24T01:40:00Z",
              },
            ],
            pagination: { page: 1, pageSize: 20, total: 1, hasMore: false },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const cp = createTempControlPlane({ gatewayFetch: mockFetch });
    try {
      await cp.gateway.connectPersonalApiKey("sk-test-usage-token");
      const usage = await cp.gateway.getAccountUsage({ days: 7 });
      expect(usage.summary.totalCreditsSpent).toBe(57.15);
      expect(usage.items[0]?.creditsCost).toBe(0.15);
      expect(usage.orders[0]?.productCode).toBe("botvis_credits_10");

      const fallback = await cp.gateway.getAccountUsage({ days: 7, category: "video" });
      expect(fallback.summary.totalCreditsSpent).toBe(250);
      expect(fallback.items[0]?.capabilityCode).toBe("video.generate");
      expect(requestedUrls.some((u) => u.includes("/v1/me/usage?"))).toBe(true);
    } finally {
      cp.close();
    }
  });
});

describe("Asset Hub Auto-Collection, Staging Lifecycle, Filtering, ZIP Bundle & E-Commerce Templates", () => {
  it("stages tangible media & office documents for 14 days, skips plain Markdown replies, and supports save/demote/purge lifecycle", () => {
    const cp = createTempControlPlane();
    try {
      // Check built-in China e-commerce cold-start templates
      const templates = cp.listBotTemplates();
      const ids = templates.map((t) => t.id);
      expect(ids).toContain("tpl-ecom-visual");
      expect(ids).toContain("tpl-ecom-copy");
      expect(ids).toContain("tpl-ecom-media");

      // Default staging retention is 14 days
      expect(cp.assetHub.getSettings().stagingRetentionDays).toBe(14);

      // Prepare real local office document files (PDF + Excel)
      const docDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-doc-collect-"));
      tempDirs.push(docDir);
      const pdfPath = NodePath.join(docDir, "audit-summary.pdf");
      const xlsxPath = NodePath.join(docDir, "budget-q4.xlsx");
      NodeFS.writeFileSync(pdfPath, Buffer.from("%PDF-1.4 fake pdf bytes"));
      NodeFS.writeFileSync(xlsxPath, Buffer.from("PK\x03\x04 fake xlsx bytes"));

      // Assistant message with structured Markdown conclusion + image URL + PDF + Excel
      const assistantReply = [
        "# 一、最需要修复的问题",
        "",
        "## 首屏结论",
        "这是一段普通的会话结论总结，带有多个标题和长文本内容，用于验证不会再被自动归集为 Markdown 资产文件，避免污染资产中心。",
        "",
        "## 附带产物文件",
        `- [审计报告 PDF](${pdfPath})`,
        `- [Q4 预算表](${xlsxPath})`,
        "",
        "![主图方案](https://cdn.botvis.dev/demo/cup-hero.png)",
      ].join("\n");

      const collected = collectAssetsFromAssistantText(cp, {
        botId: "bot-default",
        conversationId: "conv-default",
        messageId: "msg-copy-1",
        text: assistantReply,
      });

      // Only the image + 2 office documents should be collected; the plain Markdown conclusion is skipped.
      expect(collected.length).toBe(3);
      expect(collected.find((a) => a.kind === "markdown" || a.kind === "copy")).toBeUndefined();
      const imgAsset = collected.find((a) => a.kind === "image");
      const docAssets = collected.filter((a) => a.kind === "document");
      expect(imgAsset).toBeDefined();
      expect(docAssets).toHaveLength(2);
      for (const item of collected) {
        expect(item.lifecycle).toBe("staging");
        expect(item.expiresAt).toBeTruthy();
      }
      const pdfAsset = docAssets.find((a) => a.mimeType === "application/pdf")!;
      expect(pdfAsset.relativePath).toMatch(/^staging\//);
      expect(pdfAsset.localPath && NodeFS.existsSync(pdfAsset.localPath)).toBe(true);

      // Deduplication on repeat call for same message
      const repeat = collectAssetsFromAssistantText(cp, {
        botId: "bot-default",
        conversationId: "conv-default",
        messageId: "msg-copy-1",
        text: assistantReply,
      });
      expect(repeat).toHaveLength(0);

      // Promote PDF from staging -> permanent saved asset (moves staging/ -> hub/, clears expiresAt)
      const promoted = cp.store.assets.promoteAssetToSaved(cp.dataDirLayout.assetsDir, pdfAsset.id);
      expect(promoted?.lifecycle).toBe("saved");
      expect(promoted?.expiresAt).toBeNull();
      expect(promoted?.savedAt).toBeTruthy();
      expect(promoted?.relativePath).toMatch(/^hub\//);
      expect(promoted?.localPath && NodeFS.existsSync(promoted.localPath)).toBe(true);

      // Syncing saved asset mirrors it into the unified Local Asset Hub store
      const synced = syncSavedBotAssetToHub(cp, promoted!);
      expect(synced.hubAssetId).toBeTruthy();
      expect(cp.assetHub.getStore()?.getAsset(synced.hubAssetId!)?.media_type).toBe("document");

      // Starring or approving a staging asset automatically promotes it to saved
      const starred = cp.store.assets.updateAsset(
        docAssets[1]!.id,
        { status: "approved" },
        { assetsDir: cp.dataDirLayout.assetsDir },
      );
      expect(starred?.status).toBe("approved");
      expect(starred?.lifecycle).toBe("saved");
      expect(starred?.expiresAt).toBeNull();

      // Lifecycle filtering works cleanly
      const savedList = cp.store.assets.listAssets({ botId: "bot-default", lifecycle: "saved" });
      const stagingList = cp.store.assets.listAssets({
        botId: "bot-default",
        lifecycle: "staging",
      });
      expect(savedList.map((a) => a.id).sort()).toEqual([pdfAsset.id, docAssets[1]!.id].sort());
      expect(stagingList.map((a) => a.id)).toEqual([imgAsset!.id]);

      // Reverse state: demote back to staging restores TTL
      const demoted = cp.store.assets.demoteAssetToStaging(
        cp.dataDirLayout.assetsDir,
        docAssets[1]!.id,
        14,
      );
      expect(demoted?.lifecycle).toBe("staging");
      expect(demoted?.expiresAt).toBeTruthy();
      expect(demoted?.relativePath).toMatch(/^staging\//);

      // Purging expired staging removes expired items while preserving permanently saved assets
      const futureIso = new Date(Date.parse(imgAsset!.expiresAt!) + 86_400_000).toISOString();
      const purgeRes = cp.store.assets.purgeExpiredStagingAssets(futureIso);
      expect(purgeRes.purgedCount).toBe(2);
      expect(cp.store.assets.getAsset(pdfAsset.id)?.lifecycle).toBe("saved");
      expect(cp.store.assets.getAsset(imgAsset!.id)).toBeNull();

      // Batch ZIP bundle export for saved asset
      const bundle = cp.store.assets.buildAssetsZipBundle([pdfAsset.id]);
      expect(bundle.includedCount).toBe(1);
      // ZIP magic bytes "PK\x03\x04"
      expect(bundle.buffer.subarray(0, 4).toString("hex")).toBe("504b0304");
    } finally {
      cp.close();
    }
  });

  it("supports Cloud Bot Store publish, version update, and new-user pull/upgrade lifecycle", async () => {
    const dirA = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-store-author-"));
    const dirB = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-store-newuser-"));
    tempDirs.push(dirA, dirB);

    const listings = new Map<
      string,
      {
        id: string;
        slug: string;
        authorUserId: string;
        authorName: string;
        name: string;
        customRoleLabel: string;
        avatar: string;
        category: string;
        kind: "single" | "cluster";
        description: string;
        overview: string;
        latestVersion: string;
        status: "published";
        templatePayload: Record<string, unknown>;
        installCount: number;
        createdAt: string;
        updatedAt: string;
      }
    >();

    const mockFetch: typeof fetch = async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      const headers = new Headers(init?.headers);
      const auth = headers.get("authorization") ?? "";

      if (url.endsWith("/v1/me/wallet") && method === "GET") {
        return new Response(
          JSON.stringify({
            userId: "usr_author",
            userName: "Author",
            balanceCredits: 500,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.endsWith("/v1/bot-store/bots") && method === "POST") {
        expect(auth).toContain("Bearer bvk_live_author");
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        const slug = String(body.slug ?? "demo-bot");
        const now = "2026-12-22T10:00:00.000Z";
        const rec = {
          id: "botlst_demo_1",
          slug,
          authorUserId: "usr_author",
          authorName: "Author",
          name: String(body.name ?? "Demo Bot"),
          customRoleLabel: String(body.customRoleLabel ?? "Specialist"),
          avatar: String(body.avatar ?? "sparkles"),
          category: String(body.category ?? "general"),
          kind: "single" as const,
          description: String(body.description ?? ""),
          overview: String(body.overview ?? ""),
          latestVersion: String(body.version ?? "1.0.0"),
          status: "published" as const,
          templatePayload: (body.templatePayload as Record<string, unknown>) ?? {},
          installCount: 0,
          createdAt: now,
          updatedAt: now,
        };
        listings.set(slug, rec);
        return new Response(
          JSON.stringify({
            listing: { ...rec, isOwner: true },
            version: {
              id: "botver_1",
              listingId: rec.id,
              version: rec.latestVersion,
              changelog: String(body.changelog ?? ""),
              templatePayload: rec.templatePayload,
              createdAt: now,
            },
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.includes("/v1/bot-store/bots/") && method === "PUT") {
        expect(auth).toContain("Bearer bvk_live_author");
        const slug = url.split("/v1/bot-store/bots/")[1]!;
        const existing = listings.get(slug)!;
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        const updated = {
          ...existing,
          name: String(body.name ?? existing.name),
          description: String(body.description ?? existing.description),
          latestVersion: String(body.version ?? "1.1.0"),
          templatePayload:
            (body.templatePayload as Record<string, unknown>) ?? existing.templatePayload,
          updatedAt: "2026-12-22T10:05:00.000Z",
        };
        listings.set(slug, updated);
        return new Response(
          JSON.stringify({
            listing: { ...updated, isOwner: true },
            version: {
              id: "botver_2",
              listingId: updated.id,
              version: updated.latestVersion,
              changelog: String(body.changelog ?? ""),
              templatePayload: updated.templatePayload,
              createdAt: updated.updatedAt,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.includes("/v1/bot-store/bots/") && url.endsWith("/pull") && method === "POST") {
        expect(auth).toMatch(/^Bearer bvk_live_/);
        const slug = url.split("/v1/bot-store/bots/")[1]!.replace(/\/pull$/, "");
        const existing = listings.get(slug)!;
        existing.installCount += 1;
        return new Response(
          JSON.stringify({
            listing: { ...existing, isOwner: false },
            templatePayload: existing.templatePayload,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.includes("/v1/bot-store/bots") && method === "GET") {
        return new Response(
          JSON.stringify({
            items: [...listings.values()].map((item) => ({
              ...item,
              isOwner: auth.includes("bvk_live_author"),
            })),
            total: listings.size,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
    };

    const cpAuthor = new BotvisControlPlane({
      dataDir: dirA,
      vaultMasterKey: "author-vault-key-32-bytes-minimum",
      gatewayUrl: "https://gateway.botvis.dev",
      gatewayFetch: mockFetch,
    });
    const cpNewUser = new BotvisControlPlane({
      dataDir: dirB,
      vaultMasterKey: "newuser-vault-key-32-bytes-minimum",
      gatewayUrl: "https://gateway.botvis.dev",
      gatewayFetch: mockFetch,
    });

    try {
      await cpAuthor.gateway.connectPersonalApiKey("bvk_live_author_token_123456");
      const localBot = cpAuthor.createBot({
        name: "跨境选品雷达 Bot",
        customRoleLabel: "选品分析师",
        description: "v1 选品分析",
        instructions: "Analyze trending products v1.",
        tags: ["ecom"],
      });

      // 1. Author publishes v1.0.0
      const published = await cpAuthor.gateway.publishBotToCloudStore({
        recommendedModelHint: "gpt-6.3-astra",
        botId: localBot.id,
        slug: "crossborder-radar",
        category: "ecommerce",
        version: "1.0.0",
        changelog: "Initial launch",
      });
      expect(published.listing.slug).toBe("crossborder-radar");
      expect(published.listing.latestVersion).toBe("1.0.0");

      // 2. Fresh anonymous new user can browse catalog, but MUST sign in before downloading/installing
      const list1 = await cpNewUser.gateway.listCloudBotStoreListings();
      expect(list1.items).toHaveLength(1);
      expect(list1.items[0]?.isOwner).toBe(false);

      await expect(
        cpNewUser.gateway.pullCloudBotStoreListing("crossborder-radar"),
      ).rejects.toMatchObject({
        status: 401,
        code: "NOT_AUTHENTICATED",
      });
      await expect(
        cpNewUser.gateway.fetchCloudBotStorePullPayload("crossborder-radar"),
      ).rejects.toMatchObject({
        status: 401,
        code: "NOT_AUTHENTICATED",
      });

      // Sign in as new user -> pull & install succeeds with Bearer auth
      await cpNewUser.gateway.connectPersonalApiKey("bvk_live_newuser_token_654321");
      const pulled1 = await cpNewUser.gateway.pullCloudBotStoreListing("crossborder-radar");
      expect(pulled1.action).toBe("installed");
      expect(pulled1.bot.defaultModel).toBe("gpt-6.3-astra");
      expect(pulled1.installedVersion).toBe("1.0.0");
      expect(pulled1.bot.protectionMode).toBe("store_protected");
      expect(pulled1.bot.instructions).toBe("");
      expect(
        resolveRuntimeBotBlueprint(cpNewUser, cpNewUser.store.getBot(pulled1.bot.id)!).instructions,
      ).toContain("v1");

      // 3. Author updates local Bot and publishes v1.1.0 to store
      cpAuthor.updateBot(localBot.id, {
        description: "v1.1 升级版选品分析 + 利润测算",
        instructions: "Analyze trending products v1.1 with margin calculator.",
      });
      const updated = await cpAuthor.gateway.updateCloudBotStoreListing("crossborder-radar", {
        botId: localBot.id,
        version: "1.1.0",
        changelog: "Added margin calculator",
      });
      expect(updated.listing.latestVersion).toBe("1.1.0");

      // 4. New user pulls update in place (updates existing bot, no duplicate)
      const pulled2 = await cpNewUser.gateway.pullCloudBotStoreListing("crossborder-radar");
      expect(pulled2.action).toBe("updated");
      expect(pulled2.bot.id).toBe(pulled1.bot.id);
      expect(pulled2.installedVersion).toBe("1.1.0");
      expect(pulled2.bot.instructions).toBe("");
      expect(
        resolveRuntimeBotBlueprint(cpNewUser, cpNewUser.store.getBot(pulled2.bot.id)!).instructions,
      ).toContain("v1.1");
      expect(pulled2.listing.installCount).toBe(2);
    } finally {
      cpAuthor.close();
      cpNewUser.close();
    }
  });

  it("provisions and caches a long-lived CLI key via /v1/me/cli-credentials and clears it on logout", async () => {
    let mintCalls = 0;
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url === "https://botvis.dev/api/v1/auth/desktop/exchange") {
        return new Response(
          JSON.stringify({
            token_type: "Bearer",
            access_token: "bva1.oauth.access.token",
            refresh_token: "bvr_refresh_token",
            expires_in: 1800,
            session_id: "sess_oauth_1",
            user: { id: "usr_cli", name: "Tester", email: "t@botvis.dev", avatarUrl: null },
          }),
          { status: 200 },
        );
      }
      if (url === "https://gateway.botvis.dev/v1/me/wallet") {
        return new Response(
          JSON.stringify({
            userId: "usr_cli",
            userName: "Tester",
            sessionId: "sess_oauth_1",
            balanceCredits: 500,
            frozenCredits: 0,
            lifetimeRecharged: 500,
            lifetimeSpent: 0,
            dailyLimitCredits: 5000,
            spentTodayCredits: 0,
            sessionSpentTodayCredits: 0,
            updatedAt: "2026-12-23T00:00:00.000Z",
          }),
          { status: 200 },
        );
      }
      if (url === "https://gateway.botvis.dev/v1/me/cli-credentials") {
        mintCalls += 1;
        return new Response(
          JSON.stringify({
            apiKey: `bvk_live_minted_cli_${mintCalls}`,
            apiKeySource: "minted_cli_key",
            keySessionId: `sess_cli_${mintCalls}`,
            expiresAt: "2027-12-23T00:00:00.000Z",
            codexBaseUrl: "https://gateway.botvis.dev/v1/llm/v1",
            claudeBaseUrl: "https://gateway.botvis.dev/v1/llm",
            openaiBaseUrl: "https://gateway.botvis.dev/v1/llm/v1",
            balanceCredits: 500,
            models: [
              { code: "deepseek-v4.1-flash", displayName: "DeepSeek V4.1", isDefault: true },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const cp = createTempControlPlane({ gatewayFetch: mockFetch });
    try {
      const start = await cp.gateway.startDesktopOAuth({ useLoopbackServer: false });
      await cp.gateway.completeDesktopOAuth({
        callbackUrl: `botvis://auth/callback?code=code_123456&state=${start.state}`,
      });

      const first = await cp.gateway.provisionCliCredentials();
      expect(first.apiKey).toBe("bvk_live_minted_cli_1");
      expect(first.apiKeySource).toBe("minted_cli_key");
      expect(first.codexBaseUrl).toBe("https://gateway.botvis.dev/v1/llm/v1");
      expect(first.claudeBaseUrl).toBe("https://gateway.botvis.dev/v1/llm");
      expect(first.balanceCredits).toBe(500);
      expect(cp.vault.getSecretMetadata(VAULT_GATEWAY_CLI_KEY)).not.toBeNull();
      expect(mintCalls).toBe(1);

      // Second call reuses cached CLI key without re-minting
      const second = await cp.gateway.provisionCliCredentials();
      expect(second.apiKey).toBe("bvk_live_minted_cli_1");
      expect(second.apiKeySource).toBe("cached_cli_key");
      expect(mintCalls).toBe(1);

      // Logout removes the cached CLI key from Vault
      cp.gateway.logout();
      expect(cp.vault.getSecretMetadata(VAULT_GATEWAY_CLI_KEY)).toBeNull();
    } finally {
      cp.close();
    }
  });
});

describe("Botvis Non-Blocking Onboarding, In-App Billing Proxy & FEFO Wallet Sync", () => {
  it("tracks onboarding state, passes locale/method hints to Zero-SDK OAuth, and syncs /api/v1/account/wallet lots + nextExpiring", async () => {
    const nowMs = Date.parse("2026-12-23T08:00:00.000Z");
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);

      if (url === "https://botvis.dev/api/v1/auth/desktop/exchange") {
        return new Response(
          JSON.stringify({
            access_token: "bva_onboarding_token",
            refresh_token: "bvr_onboarding_refresh",
            expires_in: 1800,
            session_id: "sess_onboarding_1",
            user: { id: "usr_new", name: "新用户小杨", email: "new@botvis.dev", avatarUrl: null },
          }),
          { status: 200 },
        );
      }

      if (url === "https://botvis.dev/api/v1/account/wallet") {
        expect(headers.get("authorization")).toBe("Bearer bva_onboarding_token");
        return new Response(
          JSON.stringify({
            balanceCredits: 500,
            frozenCredits: 0,
            nextExpiring: {
              credits: 500,
              expiresAt: "2027-01-22T08:00:00.000Z",
            },
            lots: [
              {
                id: "lot_trial_1",
                sourceType: "free_trial",
                remainingCredits: 500,
                expiresAt: "2027-01-22T08:00:00.000Z",
              },
            ],
          }),
          { status: 200 },
        );
      }

      return new Response("Not Found", { status: 404 });
    });

    const cp = createTempControlPlane({ gatewayFetch: mockFetch, now: () => new Date(nowMs) });
    try {
      // 1. Fresh user starts in "unseen" onboarding state
      expect(cp.gateway.getOnboardingState().status).toBe("unseen");

      // 2. Skipping persists "skipped" cleanly without blocking local usage
      const skipped = cp.gateway.updateOnboardingState({ status: "skipped" });
      expect(skipped.status).toBe("skipped");
      expect(skipped.skippedAt).toBeTruthy();

      // 3. User later clicks "登录领 500 积分" -> locale & Zero-SDK method encoded in authorizeUrl
      const started = await cp.gateway.startDesktopOAuth({
        useLoopbackServer: false,
        locale: "zh-CN",
        preferredMethod: "wechat",
      });
      const authUrl = new URL(started.authorizeUrl);
      expect(authUrl.searchParams.get("lang")).toBe("zh-CN");
      expect(authUrl.searchParams.get("method")).toBe("wechat");

      // 4. Completing OAuth marks onboarding completed and syncs wallet lots & nextExpiring
      const acct = await cp.gateway.completeDesktopOAuth({
        callbackUrl: `botvis://auth/callback?code=new_user_code&state=${started.state}`,
      });
      expect(acct.connected).toBe(true);
      expect(acct.wallet?.balanceCredits).toBe(500);
      expect(acct.wallet?.nextExpiring?.credits).toBe(500);
      expect(acct.wallet?.lots).toHaveLength(1);
      expect(acct.wallet?.lots?.[0]?.sourceType).toBe("free_trial");
      expect(cp.gateway.getOnboardingState().status).toBe("completed");
      expect(cp.gateway.getOnboardingState().trialBonusClaimed).toBe(true);
    } finally {
      cp.close();
    }
  });

  it("proxies billing catalog, checkout, and order polling (pending -> paid) with automatic wallet balance refresh", async () => {
    let orderPolls = 0;
    let walletBalance = 500;
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);

      if (url === "https://botvis.dev/api/v1/account/wallet") {
        expect(headers.get("authorization")).toBe("Bearer bvk_billing_user");
        return new Response(
          JSON.stringify({
            balanceCredits: walletBalance,
            frozenCredits: 20,
            nextExpiring: { credits: 500, expiresAt: "2027-01-22T00:00:00.000Z" },
            lots:
              walletBalance > 500
                ? [
                    {
                      id: "lot_paid_1",
                      sourceType: "paid",
                      remainingCredits: 52500,
                      expiresAt: "2027-12-23T00:00:00.000Z",
                    },
                    {
                      id: "lot_trial_1",
                      sourceType: "free_trial",
                      remainingCredits: 500,
                      expiresAt: "2027-01-22T00:00:00.000Z",
                    },
                  ]
                : [
                    {
                      id: "lot_trial_1",
                      sourceType: "free_trial",
                      remainingCredits: 500,
                      expiresAt: "2027-01-22T00:00:00.000Z",
                    },
                  ],
          }),
          { status: 200 },
        );
      }

      if (url === "https://botvis.dev/api/v1/billing/catalog") {
        return new Response(
          JSON.stringify({
            fixedCreditsPerCny: 100,
            freeTrial: { credits: 500, validityDays: 30, valueCny: 5 },
            packages: [
              {
                productCode: "botvis_credits_10",
                credits: 1000,
                bonusPercent: 0,
                priceCny: 10,
                priceUsd: 1.5,
                validityDays: 365,
              },
              {
                productCode: "botvis_credits_500",
                credits: 52500,
                bonusPercent: 5,
                priceCny: 500,
                priceUsd: 70,
                validityDays: 365,
                popular: true,
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (url === "https://botvis.dev/api/v1/billing/checkout") {
        expect(headers.get("authorization")).toBe("Bearer bvk_billing_user");
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          productCode: string;
          currency: string;
          locale: string;
        };
        expect(body).toEqual({
          productCode: "botvis_credits_500",
          currency: "CNY",
          locale: "zh-CN",
        });
        return new Response(
          JSON.stringify({
            orderId: "ord_botvis_500_01",
            checkoutUrl: "https://botvis.dev/checkout/ord_botvis_500_01",
            creditsGranted: 52500,
            amountMinor: 50000,
            currency: "CNY",
          }),
          { status: 200 },
        );
      }

      if (url === "https://botvis.dev/api/v1/billing/orders/ord_botvis_500_01") {
        expect(headers.get("authorization")).toBe("Bearer bvk_billing_user");
        orderPolls += 1;
        if (orderPolls === 1) {
          return new Response(
            JSON.stringify({
              orderId: "ord_botvis_500_01",
              status: "pending",
              creditsGranted: 52500,
            }),
            { status: 200 },
          );
        }
        walletBalance = 53000;
        return new Response(
          JSON.stringify({
            orderId: "ord_botvis_500_01",
            status: "paid",
            creditsGranted: 52500,
            balanceCredits: 53000,
            paidAt: "2026-12-23T08:05:00.000Z",
          }),
          { status: 200 },
        );
      }

      return new Response("Not Found", { status: 404 });
    });

    const cp = createTempControlPlane({ gatewayFetch: mockFetch });
    try {
      await cp.gateway.connectPersonalApiKey("bvk_billing_user");

      const catalog = await cp.gateway.fetchBillingCatalog();
      expect(catalog.source).toBe("remote");
      expect(catalog.fixedCreditsPerCny).toBe(100);
      expect(catalog.freeTrial).toEqual({ credits: 500, validityDays: 30, valueCny: 5 });
      expect(catalog.packages.map((p) => p.productCode)).toContain("botvis_credits_500");

      const checkout = await cp.gateway.createBillingCheckout({
        productCode: "botvis_credits_500",
        currency: "CNY",
        locale: "zh-CN",
      });
      expect(checkout.orderId).toBe("ord_botvis_500_01");
      expect(checkout.creditsGranted).toBe(52500);
      expect(checkout.amountMinor).toBe(50000);

      // First poll: pending
      const poll1 = await cp.gateway.getBillingOrderStatus("ord_botvis_500_01");
      expect(poll1.status).toBe("pending");
      expect(cp.gateway.getAccountState().wallet?.balanceCredits).toBe(500);

      // Second poll: paid -> triggers automatic wallet refresh & FEFO sorting!
      const poll2 = await cp.gateway.getBillingOrderStatus("ord_botvis_500_01");
      expect(poll2.status).toBe("paid");
      expect(poll2.balanceCredits).toBe(53000);

      const refreshedAccount = cp.gateway.getAccountState();
      expect(refreshedAccount.wallet?.balanceCredits).toBe(53000);
      // FEFO: free_trial (expiring 2027-01-22) must be sorted before paid (2027-12-23)
      expect(refreshedAccount.wallet?.lots?.[0]?.id).toBe("lot_trial_1");
      expect(refreshedAccount.wallet?.lots?.[1]?.id).toBe("lot_paid_1");
    } finally {
      cp.close();
    }
  });

  it("falls back to canonical 5-tier billing catalog when remote botvis.dev is unreachable", async () => {
    const failingFetch = vi.fn<typeof fetch>().mockRejectedValue(new Error("network offline"));
    const cp = createTempControlPlane({ gatewayFetch: failingFetch });
    try {
      const catalog = await cp.gateway.fetchBillingCatalog();
      expect(catalog.source).toBe("fallback");
      expect(catalog.fixedCreditsPerCny).toBe(100);
      expect(catalog.freeTrial).toEqual({ credits: 500, validityDays: 30, valueCny: 5 });
      expect(catalog.packages).toHaveLength(5);
      expect(catalog.packages.map((p) => p.productCode)).toEqual([
        "botvis_credits_10",
        "botvis_credits_100",
        "botvis_credits_200",
        "botvis_credits_500",
        "botvis_credits_1000",
      ]);
      expect(catalog.packages[4]?.credits).toBe(110000);
      expect(catalog.packages[4]?.bonusPercent).toBe(10);
    } finally {
      cp.close();
    }
  });

  it("supports inline WeChat QR start and poll -> auto desktop OAuth login with 500 trial credits", async () => {
    let pollStep = 0;
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);

      if (url === "https://botvis.dev/api/v1/auth/config") {
        return new Response(
          JSON.stringify({
            enabled: true,
            appId: "app_botvis_prod",
            loginUrl: "https://login.youidian.com",
          }),
          { status: 200 },
        );
      }

      if (url === "https://login.youidian.com/api/v1/login/attempts") {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          appId: string;
          channel: string;
        };
        expect(body.appId).toBe("app_botvis_prod");
        expect(body.channel).toBe("WECHAT_OPEN_SCAN");
        return new Response(
          JSON.stringify({
            data: {
              attemptId: "att_wx_qr_001",
              widgetOptions: {
                appid: "wx_open_12345",
                scope: "snsapi_login",
                redirectUri: "https://login.youidian.com/api/v1/login/wechat/callback",
                state: "wx_state_xyz",
                stylelite: 1,
                fastLogin: 1,
              },
            },
          }),
          { status: 200 },
        );
      }

      if (url === "https://login.youidian.com/api/v1/login/attempts/att_wx_qr_001") {
        pollStep += 1;
        if (pollStep === 1) {
          return new Response(JSON.stringify({ data: { status: "PENDING" } }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            data: {
              status: "SUCCESS",
              result: { loginToken: "yd_login_token_wx_ok" },
            },
          }),
          { status: 200 },
        );
      }

      if (url === "https://botvis.dev/api/v1/auth/login") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { loginToken: string };
        expect(body.loginToken).toBe("yd_login_token_wx_ok");
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Set-Cookie": "botvis_session=sess_cookie_abc; Path=/; HttpOnly" },
        });
      }

      if (url === "https://botvis.dev/api/v1/auth/desktop/authorize") {
        expect(headers.get("cookie")).toContain("botvis_session=sess_cookie_abc");
        const body = JSON.parse(String(init?.body ?? "{}")) as { state: string };
        return new Response(
          JSON.stringify({
            ok: true,
            redirectUrl: `botvis://auth/callback?code=wx_desktop_code_99&state=${body.state}`,
          }),
          { status: 200 },
        );
      }

      if (url === "https://botvis.dev/api/v1/auth/desktop/exchange") {
        return new Response(
          JSON.stringify({
            access_token: "bva_wx_token",
            refresh_token: "bvr_wx_refresh",
            expires_in: 1800,
            session_id: "sess_wx_1",
            user: {
              id: "usr_wx_1",
              name: "微信商家小李",
              email: null,
              headimgurl: "https://thirdwx.qlogo.cn/mmopen/wx_avatar_132",
            },
          }),
          { status: 200 },
        );
      }

      if (url === "https://botvis.dev/api/v1/account/wallet") {
        return new Response(
          JSON.stringify({
            balanceCredits: 500,
            frozenCredits: 0,
            nextExpiring: { credits: 500, expiresAt: "2027-01-22T00:00:00.000Z" },
            lots: [
              {
                id: "lot_wx_trial",
                sourceType: "free_trial",
                remainingCredits: 500,
                expiresAt: "2027-01-22T00:00:00.000Z",
              },
            ],
          }),
          { status: 200 },
        );
      }

      return new Response("Not Found", { status: 404 });
    });

    const cp = createTempControlPlane({ gatewayFetch: mockFetch });
    try {
      const started = await cp.gateway.startWechatQrLogin({
        locale: "zh-CN",
        colorScheme: "light",
      });
      expect(started.attemptId).toBe("att_wx_qr_001");
      const qrUrl = new URL(started.qrIframeUrl);
      expect(qrUrl.origin).toBe("https://open.weixin.qq.com");
      expect(qrUrl.pathname).toBe("/connect/qrconnect");
      expect(qrUrl.searchParams.get("appid")).toBe("wx_open_12345");
      expect(qrUrl.searchParams.get("stylelite")).toBe("1");

      const poll1 = await cp.gateway.pollWechatQrLogin("att_wx_qr_001");
      expect(poll1.status).toBe("pending");

      const poll2 = await cp.gateway.pollWechatQrLogin("att_wx_qr_001");
      expect(poll2.status).toBe("success");
      expect(poll2.account?.connected).toBe(true);
      expect(poll2.account?.user?.name).toBe("微信商家小李");
      expect(poll2.account?.user?.avatarUrl).toBe("https://thirdwx.qlogo.cn/mmopen/wx_avatar_132");
      expect(poll2.account?.wallet?.balanceCredits).toBe(500);
      expect(cp.gateway.getOnboardingState().status).toBe("completed");

      // Late duplicate poll still observes settled success instead of falsely reporting expired
      const poll3 = await cp.gateway.pollWechatQrLogin("att_wx_qr_001");
      expect(poll3.status).toBe("success");
      expect(poll3.account?.connected).toBe(true);
    } finally {
      cp.close();
    }
  });

  it("deduplicates concurrent WeChat QR poll/complete requests so slow exchanges never falsely report expired", async () => {
    let loginCalls = 0;
    let releaseLogin!: () => void;
    const loginStarted = new Promise<void>((resolve) => {
      // resolved when first /api/v1/auth/login starts
      releaseLogin = resolve;
    });
    let resumeLogin!: () => void;
    const loginGate = new Promise<void>((resolve) => {
      resumeLogin = resolve;
    });

    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = String(input);

      if (url === "https://botvis.dev/api/v1/auth/config") {
        return new Response(
          JSON.stringify({
            enabled: true,
            appId: "app_botvis_prod",
            loginUrl: "https://pay.imgto.link",
          }),
          { status: 200 },
        );
      }

      if (url === "https://pay.imgto.link/api/v1/login/attempts") {
        return new Response(
          JSON.stringify({
            data: {
              attemptId: "att_wx_race_001",
              authUrl:
                "https://open.weixin.qq.com/connect/qrconnect?appid=wx_open_99&redirect_uri=https%3A%2F%2Fpassport.yinziai.com%2Fcallback&scope=snsapi_login&state=st_race",
            },
          }),
          { status: 200 },
        );
      }

      if (url === "https://pay.imgto.link/api/v1/login/attempts/att_wx_race_001") {
        return new Response(
          JSON.stringify({
            data: { status: "SUCCESS", result: { loginToken: "yd_tok_race" } },
          }),
          { status: 200 },
        );
      }

      if (url === "https://botvis.dev/api/v1/auth/login") {
        loginCalls += 1;
        releaseLogin();
        await loginGate;
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Set-Cookie": "botvis_admin_session=sess_race; Path=/; HttpOnly" },
        });
      }

      if (url === "https://botvis.dev/api/v1/auth/desktop/authorize") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { state: string };
        return new Response(
          JSON.stringify({
            ok: true,
            redirectUrl: `botvis://auth/callback?code=race_code_1&state=${body.state}`,
          }),
          { status: 200 },
        );
      }

      if (url === "https://botvis.dev/api/v1/auth/desktop/exchange") {
        return new Response(
          JSON.stringify({
            access_token: "bva_race_tok",
            refresh_token: "bvr_race_ref",
            expires_in: 1800,
            session_id: "sess_race_1",
            user: { id: "usr_race_1", name: "扫码测试用户", email: null, avatarUrl: null },
          }),
          { status: 200 },
        );
      }

      if (url === "https://botvis.dev/api/v1/account/wallet") {
        return new Response(JSON.stringify({ balanceCredits: 500, frozenCredits: 0 }), {
          status: 200,
        });
      }

      return new Response("Not Found", { status: 404 });
    });

    const cp = createTempControlPlane({ gatewayFetch: mockFetch });
    try {
      const started = await cp.gateway.startWechatQrLogin({
        locale: "zh-CN",
        colorScheme: "light",
      });
      expect(started.allowedOrigins).toEqual(
        expect.arrayContaining(["https://pay.imgto.link", "https://passport.yinziai.com"]),
      );

      // Start first poll (enters /api/v1/auth/login and pauses at loginGate)
      const firstPoll = cp.gateway.pollWechatQrLogin("att_wx_race_001");
      await loginStarted;

      // Fire overlapping poll AND direct postMessage complete while first exchange is still in flight
      const overlappingPoll = cp.gateway.pollWechatQrLogin("att_wx_race_001");
      const overlappingComplete = cp.gateway.completeWechatQrLogin({
        attemptId: "att_wx_race_001",
        loginToken: "yd_tok_race",
      });

      resumeLogin();
      const [res1, res2, res3] = await Promise.all([
        firstPoll,
        overlappingPoll,
        overlappingComplete,
      ]);

      expect(loginCalls).toBe(1);
      expect(res1.status).toBe("success");
      expect(res2.status).toBe("success");
      expect(res3.status).toBe("success");
      expect(res1.account?.connected).toBe(true);
      expect(res2.account?.user?.name).toBe("扫码测试用户");
      expect(res3.account?.user?.name).toBe("扫码测试用户");
    } finally {
      cp.close();
    }
  });

  it("enforces 5-account per-device cap with opaque busy error and sends desktop attestation headers", async () => {
    const seenHeaders: Array<{ url: string; headers: Headers }> = [];
    let currentUserId = "usr_1";

    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      seenHeaders.push({ url, headers });

      if (url === "https://botvis.dev/api/v1/auth/desktop/exchange") {
        if (currentUserId === "usr_backend_rate_limited") {
          return new Response(
            JSON.stringify({
              code: "DEVICE_TRIAL_LIMIT_EXCEEDED",
              error: "Device exceeded 5 distinct accounts",
            }),
            { status: 429 },
          );
        }
        return new Response(
          JSON.stringify({
            access_token: `bva_${currentUserId}`,
            refresh_token: `bvr_${currentUserId}`,
            expires_in: 1800,
            session_id: `sess_${currentUserId}`,
            user: { id: currentUserId, name: `User ${currentUserId}`, email: null },
          }),
          { status: 200 },
        );
      }

      if (url === "https://botvis.dev/api/v1/account/wallet") {
        // Real botvis.dev nested `{ wallet: {...}, nextExpiring, lots }` payload shape
        return new Response(
          JSON.stringify({
            wallet: {
              balanceCredits: 500,
              frozenCredits: 10,
              spentTodayCredits: 20,
              updatedAt: "2026-12-23T09:00:00.000Z",
            },
            nextExpiring: { credits: 500, expiresAt: "2027-01-22T00:00:00.000Z" },
            lots: [
              {
                id: `lot_${currentUserId}`,
                sourceType: "free_trial",
                remainingCredits: 500,
                expiresAt: "2027-01-22T00:00:00.000Z",
              },
            ],
          }),
          { status: 200 },
        );
      }

      return new Response("Not Found", { status: 404 });
    });

    const cp = createTempControlPlane({ gatewayFetch: mockFetch });
    try {
      const loginAs = async (uid: string) => {
        currentUserId = uid;
        const started = await cp.gateway.startDesktopOAuth({
          redirectUri: "botvis://auth/callback",
          useLoopbackServer: false,
        });
        return cp.gateway.completeDesktopOAuth({
          callbackUrl: `botvis://auth/callback?code=code_${uid}&state=${started.state}`,
        });
      };

      // Accounts 1..5 on same device all succeed and parse nested wallet shape properly
      for (let i = 1; i <= 5; i += 1) {
        const acct = await loginAs(`usr_${i}`);
        expect(acct.connected).toBe(true);
        expect(acct.wallet?.balanceCredits).toBe(500);
        expect(acct.wallet?.frozenCredits).toBe(10);
        cp.gateway.logout();
      }

      // Re-login of an already-seen account (#1) is still allowed
      const relogin = await loginAs("usr_1");
      expect(relogin.connected).toBe(true);
      cp.gateway.logout();

      // 6th distinct account on same device MUST be blocked with opaque "系统繁忙，请稍后再试"
      await expect(loginAs("usr_6")).rejects.toMatchObject({
        code: "SYSTEM_BUSY",
        message: "系统繁忙，请稍后再试",
        status: 503,
      });
      // Tokens must NOT be saved when blocked
      expect(cp.gateway.getAccountState().connected).toBe(false);

      // Backend 429 / DEVICE_TRIAL_LIMIT_EXCEEDED MUST also be masked as opaque "系统繁忙，请稍后再试"
      await expect(loginAs("usr_backend_rate_limited")).rejects.toMatchObject({
        code: "SYSTEM_BUSY",
        message: "系统繁忙，请稍后再试",
        status: 503,
      });

      // Verify attestation headers were attached to /api/v1/auth/desktop/exchange
      const exchangeCalls = seenHeaders.filter(
        (entry) => entry.url === "https://botvis.dev/api/v1/auth/desktop/exchange",
      );
      expect(exchangeCalls.length).toBeGreaterThanOrEqual(6);
      const firstHeaders = exchangeCalls[0]!.headers;
      expect(firstHeaders.get("x-botvis-client")).toBe("botvis-desktop");
      expect(firstHeaders.get("x-botvis-device-id")).toMatch(/^[a-f0-9]{32}$/);
      expect(firstHeaders.get("x-botvis-timestamp")).toMatch(/^\d+$/);
      expect(firstHeaders.get("x-botvis-nonce")).toMatch(/^[a-f0-9]{32}$/);
      expect(firstHeaders.get("x-botvis-signature")).toMatch(/^[a-f0-9]{64}$/);
    } finally {
      cp.close();
    }
  });

  it("supports long-lived Sub2API sk-* OAuth tokens, unified non-expiring balance, domestic gateway URL, and web-first Bot Store routing", async () => {
    const seenUrls: string[] = [];
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      seenUrls.push(url);

      if (url === "https://botvis.dev/api/v1/auth/desktop/exchange") {
        return new Response(
          JSON.stringify({
            token_type: "Bearer",
            access_token: "sk-botvis-sub2api-longlived-001",
            api_key: "sk-botvis-sub2api-longlived-001",
            refresh_token: "bvr_sub2api_refresh_001",
            expires_in: 365 * 24 * 60 * 60,
            session_id: "sess_sub2api_001",
            user: { id: "usr_sub2api", name: "Sub2API User", email: "sub2api@botvis.dev" },
          }),
          { status: 200 },
        );
      }

      if (url === "https://botvis.dev/api/v1/account/wallet") {
        return new Response(
          JSON.stringify({
            unifiedBalance: true,
            wallet: {
              balanceCredits: 53000,
              frozenCredits: 0,
              spentTodayCredits: 120,
              updatedAt: "2026-12-23T11:00:00.000Z",
            },
            nextExpiring: null,
            lots: [],
          }),
          { status: 200 },
        );
      }

      if (url === "https://botvis.dev/v1/bot-store/bots") {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: "bs_web_1",
                slug: "web-hosted-bot",
                name: "Web Hosted Bot",
                category: "general",
                kind: "single",
                description: "Served from botvis.dev",
                latestVersion: "1.0.0",
                status: "published",
              },
            ],
            total: 1,
          }),
          { status: 200 },
        );
      }

      return new Response("Not Found", { status: 404 });
    });

    const cp = createTempControlPlane({
      gatewayFetch: mockFetch,
      gatewayUrl: "https://cn-gateway.botvis.dev",
    });
    try {
      const started = await cp.gateway.startDesktopOAuth({
        redirectUri: "botvis://auth/callback",
        useLoopbackServer: false,
      });
      const acct = await cp.gateway.completeDesktopOAuth({
        callbackUrl: `botvis://auth/callback?code=code_sub2api&state=${started.state}`,
      });

      expect(acct.connected).toBe(true);
      expect(acct.gatewayUrl).toBe("https://cn-gateway.botvis.dev");
      expect(acct.wallet?.balanceCredits).toBe(53000);
      expect(acct.wallet?.lots).toEqual([]);
      expect(acct.wallet?.nextExpiring).toBeNull();

      // Long-lived sk-* key is returned directly to official Codex setup without triggering refresh
      const llmToken = await cp.gateway.resolveOfficialLlmToken();
      expect(llmToken).toBe("sk-botvis-sub2api-longlived-001");
      expect(seenUrls.some((u) => u.includes("/api/v1/auth/desktop/refresh"))).toBe(false);

      // Bot Store list hits botvis.dev (webUrl) directly instead of the Sub2API gateway
      const storeList = await cp.gateway.listCloudBotStoreListings();
      expect(storeList.remoteError).toBeNull();
      expect(storeList.items.map((i) => i.slug)).toEqual(["web-hosted-bot"]);
      expect(seenUrls).toContain("https://botvis.dev/v1/bot-store/bots");
      expect(seenUrls.some((u) => u.startsWith("https://cn-gateway.botvis.dev/v1/bot-store"))).toBe(
        false,
      );
    } finally {
      cp.close();
    }
  });

  it("persists billing, capability, and model pricing catalogs in SQLite and only re-fetches remotely on force refresh", async () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-gw-cache-test-"));
    tempDirs.push(dir);

    let billingFetches = 0;
    let capabilityFetches = 0;
    let modelPricingFetches = 0;
    let failRemote = false;

    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (failRemote) {
        return new Response(JSON.stringify({ error: "upstream unavailable" }), { status: 503 });
      }
      if (url === "https://botvis.dev/api/v1/billing/catalog") {
        billingFetches += 1;
        return new Response(
          JSON.stringify({
            fixedCreditsPerCny: 100,
            freeTrial: { credits: 500, validityDays: 30, valueCny: 5 },
            packs: [
              {
                code: "botvis_credits_10",
                nameZh: "轻量体验包",
                credits: billingFetches === 1 ? 1000 : 1200,
                bonusPercent: billingFetches === 1 ? 0 : 20,
                priceCnyMinor: 1000,
                priceUsdMinor: 150,
                validityDays: 365,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === "https://gateway.botvis.dev/v1/capabilities") {
        capabilityFetches += 1;
        return new Response(
          JSON.stringify({
            baseCreditsPerCny: 100,
            capabilities: [
              {
                code: "image.generate",
                name: "Image Generate",
                category: "media_tool",
                defaultModelCode: "img-v1",
                models: [
                  {
                    code: "img-v1",
                    displayName: capabilityFetches === 1 ? "Image V1" : "Image V2",
                    isDefault: true,
                    estimatedCredits: capabilityFetches === 1 ? 8 : 10,
                    availableChannels: 1,
                  },
                ],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/v1/model-pricing")) {
        modelPricingFetches += 1;
        return new Response(
          JSON.stringify({
            catalogVersion: modelPricingFetches === 1 ? "v1" : "v2",
            generatedAt: "2026-12-24T01:00:00.000Z",
            baseCreditsPerCny: 100,
            baselineModelCode: "gpt-5.4",
            inputWeight: 0.75,
            outputWeight: 0.25,
            models: [
              {
                modelCode: "gpt-5.4",
                displayName: "GPT-5.4",
                vendor: "openai",
                channelSource: "official",
                billingMode: "token",
                inputCreditsPer1M: modelPricingFetches === 1 ? 250 : 300,
                outputCreditsPer1M: 1000,
                cacheReadCreditsPer1M: 25,
                cacheWriteCreditsPer1M: 312.5,
                peak_rate_enabled: true,
                peak_start: "19:00",
                peak_end: "23:00",
                peak_rate_multiplier: 1.5,
                time_pricing: {
                  timezone: "Asia/Shanghai",
                  weekdays_only: true,
                  periods: [{ start_time: "09:00", end_time: "12:00", multiplier: 1.25 }],
                },
                intervals: [
                  {
                    min_tokens: 0,
                    max_tokens: 200000,
                    input_credits_per_1m: 250,
                    output_credits_per_1m: 1000,
                  },
                ],
                blendedCreditsPer1M: 438,
                isBaseline: true,
                consumptionSpeed: 1,
                rateDescription: "1×",
                sortOrder: 1,
                enabled: true,
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const cp1 = new BotvisControlPlane({
      dataDir: dir,
      gatewayWebUrl: "https://botvis.dev",
      gatewayUrl: "https://gateway.botvis.dev",
      gatewayFetch: mockFetch,
    });
    try {
      const b1 = await cp1.gateway.fetchBillingCatalog();
      const c1 = await cp1.gateway.fetchCapabilitiesCatalog();
      const m1 = await cp1.gateway.fetchModelPricingTable();
      expect(b1.packages[0]?.credits).toBe(1000);
      expect(c1.capabilities[0]?.models[0]?.estimatedCredits).toBe(8);
      expect(m1.catalogVersion).toBe("v1");
      expect(m1.models[0]?.inputCreditsPer1M).toBe(250);
      expect(m1.models[0]?.cacheReadCreditsPer1M).toBe(25);
      expect(m1.models[0]?.cacheWriteCreditsPer1M).toBe(312.5);
      expect(m1.models[0]?.peakRate).toMatchObject({
        enabled: true,
        start: "19:00",
        end: "23:00",
        multiplier: 1.5,
      });
      expect(m1.models[0]?.timePricing).toMatchObject({
        timezone: "Asia/Shanghai",
        weekdaysOnly: true,
        periods: [{ startTime: "09:00", endTime: "12:00", multiplier: 1.25 }],
      });
      expect(m1.models[0]?.longContextTiers?.[0]?.inputCreditsPer1M).toBe(250);
      expect(billingFetches).toBe(1);
      expect(capabilityFetches).toBe(1);
      expect(modelPricingFetches).toBe(1);

      // Subsequent reads hit SQLite cache without remote calls.
      await cp1.gateway.fetchBillingCatalog();
      await cp1.gateway.fetchCapabilitiesCatalog();
      await cp1.gateway.fetchModelPricingTable();
      expect(billingFetches).toBe(1);
      expect(capabilityFetches).toBe(1);
      expect(modelPricingFetches).toBe(1);
    } finally {
      cp1.close();
    }

    // Reopening a fresh control plane against the same SQLite DB still serves cached pricing with zero remote calls.
    const cp2 = new BotvisControlPlane({
      dataDir: dir,
      gatewayWebUrl: "https://botvis.dev",
      gatewayUrl: "https://gateway.botvis.dev",
      gatewayFetch: mockFetch,
    });
    try {
      const bCached = await cp2.gateway.fetchBillingCatalog();
      const cCached = await cp2.gateway.fetchCapabilitiesCatalog();
      const mCached = await cp2.gateway.fetchModelPricingTable();
      expect(bCached.packages[0]?.credits).toBe(1000);
      expect(cCached.capabilities[0]?.models[0]?.estimatedCredits).toBe(8);
      expect(mCached.catalogVersion).toBe("v1");
      expect(mCached.models[0]?.cacheWriteCreditsPer1M).toBe(312.5);
      expect(mCached.models[0]?.peakRate?.multiplier).toBe(1.5);
      expect(mCached.models[0]?.timePricing?.periods[0]?.startTime).toBe("09:00");
      expect(billingFetches).toBe(1);
      expect(capabilityFetches).toBe(1);
      expect(modelPricingFetches).toBe(1);

      // Explicit force refresh fetches fresh data from remote and updates SQLite cache.
      const bFresh = await cp2.gateway.fetchBillingCatalog({ force: true });
      const cFresh = await cp2.gateway.fetchCapabilitiesCatalog({ force: true });
      const mFresh = await cp2.gateway.fetchModelPricingTable({ force: true });
      expect(bFresh.packages[0]?.credits).toBe(1200);
      expect(cFresh.capabilities[0]?.models[0]?.estimatedCredits).toBe(10);
      expect(mFresh.catalogVersion).toBe("v2");
      expect(mFresh.models[0]?.inputCreditsPer1M).toBe(300);
      expect(billingFetches).toBe(2);
      expect(capabilityFetches).toBe(2);
      expect(modelPricingFetches).toBe(2);

      // Failed force refresh keeps cached entries intact and surfaces error.
      failRemote = true;
      const bErr = await cp2.gateway.fetchBillingCatalog({ force: true });
      const cErr = await cp2.gateway.fetchCapabilitiesCatalog({ force: true });
      const mErr = await cp2.gateway.fetchModelPricingTable({ force: true });
      expect(bErr.packages[0]?.credits).toBe(1200);
      expect(bErr.error).toContain("upstream unavailable");
      expect(cErr.capabilities[0]?.models[0]?.estimatedCredits).toBe(10);
      expect(cErr.error).toContain("upstream unavailable");
      expect(mErr.catalogVersion).toBe("v2");
      expect(mErr.error).toContain("upstream unavailable");
    } finally {
      cp2.close();
    }
  });

  it("enforces the 4-level capability model/resolution/duration priority chain and enriches transparent invocation results", async () => {
    const invokedBodies: Array<{
      capability?: string;
      model?: string;
      resolution?: string;
      duration?: number;
    }> = [];

    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/me/wallet")) {
        return new Response(
          JSON.stringify({
            balanceCredits: 1000,
            frozenCredits: 0,
            lifetimeRecharged: 1000,
            lifetimeSpent: 0,
            dailyLimitCredits: 50000,
            spentTodayCredits: 0,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/v1/capabilities")) {
        return new Response(
          JSON.stringify({
            baseCreditsPerCny: 100,
            capabilities: [
              {
                code: "image.generate",
                name: "图片生成",
                category: "image",
                defaultModelCode: "nano-banana-2-ext",
                models: [
                  {
                    code: "nano-banana-2-ext",
                    displayName: "Nano Banana 2（高性价比特惠通道 · 默认主力）",
                    isDefault: true,
                    supportedResolutions: ["1024x1024", "2K", "4K"],
                    defaultResolution: "1024x1024",
                    supportedDurations: [],
                    defaultDuration: null,
                    estimatedCredits: 12,
                    availableChannels: 1,
                    billingUnit: "per_image",
                    pricingTiers: [
                      { resolution: "1024x1024", credits: 12 },
                      { resolution: "2K", credits: 14 },
                      { resolution: "4K", credits: 18 },
                    ],
                  },
                  {
                    code: "gpt-image-2.6-flare",
                    displayName: "GPT Image 2.6 Flare（高清稳定主力）",
                    isDefault: false,
                    supportedResolutions: ["1024x1024", "2048x2048"],
                    defaultResolution: "1024x1024",
                    supportedDurations: [],
                    defaultDuration: null,
                    estimatedCredits: 57,
                    availableChannels: 2,
                    billingUnit: "per_image",
                  },
                  {
                    code: "nano-banana-pro-official",
                    displayName: "Nano Banana Pro（官方直连渠道兜底 · 价格更高）",
                    isDefault: false,
                    supportedResolutions: ["1024x1024", "2K"],
                    defaultResolution: "1024x1024",
                    supportedDurations: [],
                    defaultDuration: null,
                    estimatedCredits: 105,
                    availableChannels: 1,
                    billingUnit: "per_image",
                    defaultParams: {
                      pricingNotice: "官方直连通道单价较高，仅在主通道波动时兜底使用。",
                    },
                  },
                ],
              },
              {
                code: "video.generate",
                name: "视频生成",
                category: "video",
                defaultModelCode: "seedance_2.0_mini",
                models: [
                  {
                    code: "seedance_2.0_mini",
                    displayName: "Seedance 2.0 Mini",
                    isDefault: true,
                    supportedResolutions: ["720p"],
                    defaultResolution: "720p",
                    supportedDurations: [5, 10],
                    defaultDuration: 5,
                    estimatedCredits: 282,
                    availableChannels: 1,
                    billingUnit: "per_second",
                  },
                  {
                    code: "seedance_2.0",
                    displayName: "Seedance 2.0",
                    isDefault: false,
                    supportedResolutions: ["720p", "1080p"],
                    defaultResolution: "720p",
                    supportedDurations: [5, 8, 10],
                    defaultDuration: 5,
                    estimatedCredits: 557,
                    availableChannels: 1,
                    billingUnit: "per_second",
                  },
                ],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/v1/invoke")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          capability?: string;
          model?: string;
          resolution?: string;
          duration?: number;
        };
        invokedBodies.push(body);
        const resolvedModel =
          body.model ??
          (body.capability === "video.generate" ? "seedance_2.0_mini" : "nano-banana-2-ext");
        return new Response(
          JSON.stringify({
            requestId: `req_${invokedBodies.length}`,
            capability: body.capability,
            model: resolvedModel,
            resolution: body.resolution ?? "1024x1024",
            duration: body.duration ?? null,
            channelCode: resolvedModel === "nano-banana-pro-official" ? "official-direct" : "ext",
            chargedCredits: resolvedModel === "nano-banana-pro-official" ? 105 : 12,
            remainingCredits: 880,
            data: {
              images: [{ b64_json: Buffer.from("png-bytes").toString("base64") }],
            },
          }),
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    // Unit-level pure priority checks
    const pureL1 = resolveCapabilityInvocationParams({
      request: {
        capability: "video.generate",
        model: "explicit-m",
        resolution: "1080p",
        duration: 10,
      },
      slot: { gatewayModel: "slot-m", gatewayResolution: "480p", gatewayDuration: 4 },
      botOverride: { model: "bot-m", resolution: "720p", duration: 8 },
    });
    expect(pureL1).toEqual({
      model: "explicit-m",
      resolution: "1080p",
      duration: 10,
      modelSource: "request",
      resolutionSource: "request",
      durationSource: "request",
    });

    const pureL2 = resolveCapabilityInvocationParams({
      request: { capability: "video.generate" },
      slot: { gatewayModel: "slot-m", gatewayResolution: "480p", gatewayDuration: 4 },
      botOverride: { model: "bot-m", resolution: "720p", duration: 8 },
    });
    expect(pureL2).toEqual({
      model: "bot-m",
      resolution: "720p",
      duration: 8,
      modelSource: "bot_override",
      resolutionSource: "bot_override",
      durationSource: "bot_override",
    });

    const pureL3 = resolveCapabilityInvocationParams({
      request: { capability: "video.generate" },
      slot: { gatewayModel: "slot-m", gatewayResolution: "480p", gatewayDuration: 4 },
      botOverride: { model: "bot-m" },
    });
    expect(pureL3).toEqual({
      model: "bot-m",
      resolution: "480p",
      duration: 4,
      modelSource: "bot_override",
      resolutionSource: "global_slot",
      durationSource: "global_slot",
    });

    const pureL4 = resolveCapabilityInvocationParams({
      request: { capability: "image.generate" },
      slot: { gatewayModel: null, gatewayResolution: null, gatewayDuration: null },
      botOverride: null,
    });
    expect(pureL4).toEqual({
      model: undefined,
      resolution: undefined,
      duration: undefined,
      modelSource: "gateway_default",
      resolutionSource: "gateway_default",
      durationSource: "gateway_default",
    });

    const cp = createTempControlPlane({ gatewayFetch: mockFetch });
    try {
      await cp.gateway.connectPersonalApiKey("bvk_live_priority_test");
      const catalog = await cp.gateway.fetchCapabilitiesCatalog({ force: true });

      // Bot with no overrides (legacy/default behavior) -> Level 4 (gateway default)
      const legacyBot = cp.createBot({ name: "Legacy Bot", autoOnboard: false });
      expect(legacyBot.capabilityModelOverrides).toBeUndefined();

      const resL4 = await cp.gateway.invokeCapability({
        capability: "image.generate",
        botId: legacyBot.id,
        params: { prompt: "L4 default" },
      });
      expect(invokedBodies[0]?.model).toBeUndefined();
      expect(resL4.model).toBe("nano-banana-2-ext");
      expect(resL4.modelSource).toBe("gateway_default");
      expect(resL4.modelDisplayName).toContain("Nano Banana 2");
      expect(resL4.pricingNotice).toBeNull();
      expect(resL4.registeredAssets[0]?.metadata?.chargedCredits).toBe(12);

      // Level 3: set global slot default
      cp.gateway.updateCapabilitySlotConfig({
        capability: "image.generate",
        gatewayModel: "gpt-image-2.6-flare",
        gatewayResolution: "2048x2048",
      });
      cp.gateway.updateCapabilitySlotConfig({
        capability: "video.generate",
        gatewayModel: "seedance_2.0_mini",
        gatewayResolution: "720p",
        gatewayDuration: 5,
      });

      const resL3 = await cp.gateway.invokeCapability({
        capability: "image.generate",
        botId: legacyBot.id,
        params: { prompt: "L3 global slot" },
      });
      expect(invokedBodies[1]?.model).toBe("gpt-image-2.6-flare");
      expect(invokedBodies[1]?.resolution).toBe("2048x2048");
      expect(resL3.modelSource).toBe("global_slot");

      // Level 2: Bot override beats global slot (and inherits resolution/duration selectively)
      const posterBot = cp.createBot({
        name: "Poster Bot",
        autoOnboard: false,
        capabilityModelOverrides: {
          "image.generate": { model: "  nano-banana-pro-official  ", resolution: "2K" },
          "video.generate": { model: "seedance_2.0", duration: 8 },
          "audio.tts": { model: "   ", resolution: null, duration: 0 },
        },
      });
      // Empty audio.tts entry must be stripped during sanitization
      expect(posterBot.capabilityModelOverrides).toEqual({
        "image.generate": { model: "nano-banana-pro-official", resolution: "2K" },
        "video.generate": { model: "seedance_2.0", duration: 8 },
      });

      const effectiveForPoster = cp.gateway.resolveEffectiveDefaultModel("image.generate", {
        botId: posterBot.id,
        catalog,
      });
      expect(effectiveForPoster.source).toBe("bot_override");
      expect(effectiveForPoster.modelCode).toBe("nano-banana-pro-official");
      expect(effectiveForPoster.resolution).toBe("2K");
      expect(effectiveForPoster.pricingNotice).toContain("官方直连");

      const resL2Img = await cp.gateway.invokeCapability({
        capability: "image.generate",
        botId: posterBot.id,
        params: { prompt: "L2 bot override" },
      });
      expect(invokedBodies[2]?.model).toBe("nano-banana-pro-official");
      expect(invokedBodies[2]?.resolution).toBe("2K");
      expect(resL2Img.modelSource).toBe("bot_override");
      expect(resL2Img.chargedCredits).toBe(105);
      expect(resL2Img.pricingNotice).toContain("官方直连通道单价较高");
      expect(resL2Img.registeredAssets[0]?.metadata?.pricingNotice).toContain("官方直连");
      expect(resL2Img.registeredAssets[0]?.metadata?.modelSource).toBe("bot_override");

      // Video call omits resolution -> inherits 720p from global slot while model/duration come from Bot override!
      await cp.gateway.invokeCapability({
        capability: "video.generate",
        botId: posterBot.id,
        params: { prompt: "L2 video partial inheritance" },
      });
      expect(invokedBodies[3]?.model).toBe("seedance_2.0");
      expect(invokedBodies[3]?.resolution).toBe("720p");
      expect(invokedBodies[3]?.duration).toBe(8);

      // Level 1: Explicit request argument overrides Bot override
      const resL1 = await cp.gateway.invokeCapability({
        capability: "image.generate",
        botId: posterBot.id,
        model: "nano-banana-2-ext",
        resolution: "4K",
        params: { prompt: "L1 explicit override" },
      });
      expect(invokedBodies[4]?.model).toBe("nano-banana-2-ext");
      expect(invokedBodies[4]?.resolution).toBe("4K");
      expect(resL1.modelSource).toBe("request");

      // Connector inventory exposes global default model & credits clearly
      const inv = buildMcpConnectorsInventory(cp);
      const imgConnector = inv.connectors.find((c) => c.capabilityCode === "image.generate");
      expect(imgConnector?.modelDisplayName).toContain("GPT Image 2.6 Flare");
      expect(imgConnector?.estimatedCredits).toBe(57);
      expect(imgConnector?.modelSummary).toContain("57 积分/张");

      // Bot CRUD update preserves overrides when omitted, updates when changed, clears when empty
      const unchangedUpdate = cp.updateBot(posterBot.id, { description: "Updated desc" });
      expect(unchangedUpdate.capabilityModelOverrides).toEqual({
        "image.generate": { model: "nano-banana-pro-official", resolution: "2K" },
        "video.generate": { model: "seedance_2.0", duration: 8 },
      });
      const clearedUpdate = cp.updateBot(posterBot.id, { capabilityModelOverrides: {} });
      expect(clearedUpdate.capabilityModelOverrides).toBeUndefined();
      expect(cp.store.getBot(posterBot.id)?.capabilityModelOverrides).toBeUndefined();

      // BotPack export & install round-trips capabilityModelOverrides
      const packedBot = cp.createBot({
        name: "Packable Design Bot",
        instructions: "Create posters with botvis_generate_image",
        autoOnboard: false,
        capabilityModelOverrides: {
          "image.generate": { model: "gpt-image-2.6-flare", resolution: "2048x2048" },
        },
      });
      const preview = buildSanitizedBotPack(cp, {
        botIds: [packedBot.id],
        name: "Poster Pack",
        slug: "poster-pack",
        version: "1.0.0",
        description: "Test pack with capabilityModelOverrides",
      });
      expect(preview.manifest.bots[0]?.capabilityModelOverrides).toEqual({
        "image.generate": { model: "gpt-image-2.6-flare", resolution: "2048x2048" },
      });
      const installed = installBotPack(cp, preview.manifest);
      expect(installed.bots[0]?.capabilityModelOverrides).toEqual({
        "image.generate": { model: "gpt-image-2.6-flare", resolution: "2048x2048" },
      });
    } finally {
      cp.close();
    }
  });

  it("extracts and auto-registers nested async task media URLs (e.g. apimart data.data.result.images[0].url[0])", async () => {
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/me/profile")) {
        return new Response(
          JSON.stringify({
            user: { id: "u_nested", email: "nested@botvis.dev", name: "Nested Tester" },
            wallet: { balanceCredits: 200 },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/v1/me/wallet") || url.endsWith("/api/v1/account/wallet")) {
        return new Response(
          JSON.stringify({
            wallet: {
              balanceCredits: 200,
              frozenCredits: 0,
              lifetimeRecharged: 200,
              lifetimeSpent: 0,
              dailyLimitCredits: 50000,
              spentTodayCredits: 0,
              updatedAt: "2026-12-31T02:00:00Z",
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/v1/invoke")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { capability?: string };
        if (body.capability === "video.generate") {
          return new Response(
            JSON.stringify({
              requestId: "bvreq_apimart_nested_vid_1",
              capability: "video.generate",
              model: "seedance-2.0",
              channelCode: "apimart#2",
              chargedCredits: 25,
              remainingCredits: 163,
              data: {
                code: 200,
                data: {
                  id: "task_nested_vid_1",
                  status: "completed",
                  result: {
                    videos: [{ url: ["https://upload.apimart.ai/f/video/demo.mp4"] }],
                  },
                },
              },
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            requestId: "bvreq_apimart_nested_1",
            capability: "image.generate",
            model: "nano-banana-2-ext",
            channelCode: "apimart#2",
            chargedCredits: 12,
            remainingCredits: 188,
            data: {
              code: 200,
              data: {
                id: "task_nested_img_1",
                status: "completed",
                result: {
                  images: [
                    {
                      url: [
                        "https://upload.apimart.ai/f/image/thermos-clean-1.jpg",
                        "https://upload.apimart.ai/f/image/thermos-clean-2.jpg",
                      ],
                    },
                  ],
                },
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("https://upload.apimart.ai/f/image/")) {
        return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), {
          status: 200,
          headers: { "Content-Type": "image/jpeg" },
        });
      }
      if (url.startsWith("https://upload.apimart.ai/f/video/")) {
        return new Response(new Uint8Array([0x00, 0x00, 0x00, 0x18]), {
          status: 200,
          headers: { "Content-Type": "video/mp4" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const cp = createTempControlPlane({ gatewayFetch: mockFetch });
    try {
      await cp.gateway.connectPersonalApiKey("bvk_live_nested_token");
      const res = await cp.gateway.invokeCapability({
        capability: "image.generate",
        botId: "bot-default",
        conversationId: "conv-nested",
        params: { prompt: "白底棚拍保温杯主图" },
      });

      expect(res.registeredAssets).toHaveLength(2);
      expect(res.registeredAssets[0]!.sourceUrl).toBe(
        "https://upload.apimart.ai/f/image/thermos-clean-1.jpg",
      );
      expect(res.registeredAssets[0]!.localPath).toBeTruthy();
      expect(res.registeredAssets[0]!.mimeType).toBe("image/jpeg");
      expect(res.registeredAssets[1]!.sourceUrl).toBe(
        "https://upload.apimart.ai/f/image/thermos-clean-2.jpg",
      );
      expect(res.registeredAssets[1]!.localPath).toBeTruthy();

      const vidRes = await cp.gateway.invokeCapability({
        capability: "video.generate",
        botId: "bot-default",
        conversationId: "conv-nested",
        params: { prompt: "保温杯 360 度旋转展示" },
      });
      expect(vidRes.registeredAssets).toHaveLength(1);
      expect(vidRes.registeredAssets[0]!.kind).toBe("video");
      expect(vidRes.registeredAssets[0]!.sourceUrl).toBe(
        "https://upload.apimart.ai/f/video/demo.mp4",
      );
      expect(vidRes.registeredAssets[0]!.localPath).toBeTruthy();
    } finally {
      cp.close();
    }
  });
});
