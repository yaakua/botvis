import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { BOTVIS_HTTP_ROUTES } from "@botvis/contracts";
import { AuthOrchestrationReadScope } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter } from "effect/http";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import * as EnvironmentAuth from "../../../apps/server/src/auth/EnvironmentAuth.ts";
import {
  ServerProduct,
  composeExperimentalServerFeatures,
  productHttpRoutesLayer,
} from "../../../apps/server/src/extensionApi.ts";
import { sanitizeDiagnosticText } from "./appDiagnosticsService.ts";
import { BotvisControlPlane, makeBotvisControlPlaneLayer } from "./runtime.ts";
import { BOTVIS_SERVER_FEATURE } from "./serverFeature.ts";

describe("app telemetry & sanitized diagnostics services", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempCp(fetchImpl: typeof fetch) {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-devcenter-unit-"));
    tempDirs.push(dir);
    return new BotvisControlPlane({
      dataDir: dir,
      dbPath: NodePath.join(dir, "state.sqlite"),
      artifactsDir: NodePath.join(dir, "artifacts"),
      vaultFilePath: NodePath.join(dir, "vault.enc"),
      vaultMasterKey: Buffer.alloc(32, 7),
      gatewayWebUrl: "https://store.example.test",
      gatewayFetch: fetchImpl,
      skipSeed: false,
      disableAssetHubServer: true,
    });
  }

  it("scrubs sensitive paths, cookies, headers, secret slot names, signed URLs, phones, emails, and SQL", () => {
    const input = [
      "Error reading /Users/张三/Documents/private-payroll.xlsx",
      "Win path C:\\Users\\Alice\\secrets\\tokens.json",
      "Cookie: sid=supersecretcookie123; csrf=xyz",
      "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.aaaaaaaa.bbbbbbbb",
      "Vault ref secret://douyin/youyidian-enterprise failed",
      "Key sk-proj-1234567890abcdef12345678",
      "URL https://cdn.example.com/v.mp4?signature=abc123&expires=999",
      "LAN http://192.168.1.55:8080/internal",
      "Contact bob@example.com or +86 138-0013-8000",
      "SELECT user_phone, api_token FROM customer_orders WHERE id = 1",
    ].join("\n");

    const result = sanitizeDiagnosticText(input, { maxLines: 80, maxBytes: 16_384 });
    expect(result.text).not.toContain("张三");
    expect(result.text).not.toContain("private-payroll");
    expect(result.text).not.toContain("tokens.json");
    expect(result.text).not.toContain("supersecretcookie123");
    expect(result.text).not.toContain("eyJhbGciOi");
    expect(result.text).not.toContain("youyidian-enterprise");
    expect(result.text).not.toContain("sk-proj-123456");
    expect(result.text).not.toContain("signature=abc123");
    expect(result.text).not.toContain("192.168.1.55");
    expect(result.text).not.toContain("bob@example.com");
    expect(result.text).not.toContain("138-0013-8000");
    expect(result.text).not.toContain("customer_orders");
    expect(result.text).not.toContain("user_phone");
    expect(result.omittedReasons.length).toBeGreaterThanOrEqual(5);
  });

  it("enforces opt-in default false, Vault receipt token, preview freeze, timeout recovery, and withdraw gate", async () => {
    let postAttempts = 0;
    const capture: {
      headers: Headers | null;
      body: Record<string, unknown> | null;
    } = { headers: null, body: null };
    let withdrawShouldFail = true;
    const recipientRevision = "rev1_abcdef0123456789abcdef01";

    const mockFetch: typeof fetch = vi.fn(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith("/v1/bot-store/bots/lst_social")) {
          return new Response(
            JSON.stringify({
              listing: {
                id: "lst_social",
                slug: "social-pub",
                name: "Social Publisher",
                authorName: "Studio A",
                latestVersion: "1.0.0",
              },
              developerCenter: {
                protocolVersions: [1],
                recipientRevision,
                capabilities: { events: true, diagnostics: true, developerRead: true },
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.endsWith("/v1/bot-store/apps/lst_social/diagnostics")) {
          postAttempts += 1;
          capture.headers = new Headers(init?.headers);
          capture.body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          if (postAttempts === 1) {
            throw new Error("Simulated timeout after server accepted");
          }
          return new Response(
            JSON.stringify({
              reportId: "rpt_1",
              status: "open",
              createdAt: "2026-12-26T00:00:00Z",
              detailExpiresAt: "2027-01-25T00:00:00Z",
              receiptExpiresAt: "2027-03-26T00:00:00Z",
            }),
            { status: 201, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/v1/bot-store/reports/by-submission/")) {
          return new Response(
            JSON.stringify({
              reportId: "rpt_1",
              status: "open",
              createdAt: "2026-12-26T00:00:00Z",
              detailExpiresAt: "2027-01-25T00:00:00Z",
              receiptExpiresAt: "2027-03-26T00:00:00Z",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.endsWith("/v1/bot-store/reports/rpt_1") && init?.method === "DELETE") {
          if (withdrawShouldFail) return new Response("err", { status: 503 });
          return new Response(null, { status: 204 });
        }
        if (url.endsWith("/v1/bot-store/apps/lst_social/events")) {
          // Must NEVER include Authorization or Cookie headers!
          const hdrs = new Headers(init?.headers);
          expect(hdrs.get("authorization")).toBeNull();
          expect(hdrs.get("cookie")).toBeNull();
          return new Response(JSON.stringify({ accepted: [], duplicate: [], rejected: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("not found", { status: 404 });
      },
    );

    const cp = makeTempCp(mockFetch);
    const privacy = await cp.appTelemetry.getPrivacyState();
    expect(privacy.listings).toEqual([]);

    // Record incident with sensitive log snapshot
    const inc = cp.appDiagnostics.recordIncident({
      listingId: "lst_social",
      slug: "social-pub",
      appName: "Social Publisher",
      appVersion: "1.0.0",
      source: "mcp_tool",
      component: "dependency",
      category: "environment",
      code: "DEPENDENCY_MISSING",
      rawLogTail: "ffmpeg missing at /Users/yangkui/secret.mp4\nCookie: abc=123",
    });

    // Platform error must NOT be reportable to third-party developers
    const platInc = cp.appDiagnostics.recordIncident({
      listingId: "lst_social",
      source: "chat_turn",
      component: "runtime",
      category: "platform",
      code: "UNKNOWN",
    });
    expect(
      cp.appDiagnostics.resolveIncident({ incidentRef: platInc.incidentRef }).canReportToDeveloper,
    ).toBe(false);

    // Create preview -> verify scrubbed snapshot and zero findings/original leaked
    const preview = await cp.appDiagnostics.createPreview({
      principalSubject: "sub_user_1",
      incidentRef: inc.incidentRef,
      includeLogs: true,
      userNote: "Hit error with bob@example.com",
    });
    expect(preview.payload.logTail).not.toContain("yangkui");
    expect(preview.payload.logTail).not.toContain("secret.mp4");
    expect(preview.payload.logTail).not.toContain("abc=123");
    expect(preview.payload.userNote).not.toContain("bob@example.com");
    expect("findings" in (preview.payload as unknown as Record<string, unknown>)).toBe(false);

    // Wrong principal cannot confirm
    await expect(
      cp.appDiagnostics.confirmPreview({
        principalSubject: "sub_other",
        snapshotId: preview.snapshotId,
      }),
    ).rejects.toThrow();

    // Concurrent double-click confirm -> timeout recovered cleanly via by-submission probe
    const [r1, r2] = await Promise.all([
      cp.appDiagnostics.confirmPreview({
        principalSubject: "sub_user_1",
        snapshotId: preview.snapshotId,
      }),
      cp.appDiagnostics.confirmPreview({
        principalSubject: "sub_user_1",
        snapshotId: preview.snapshotId,
      }),
    ]);
    expect(r1.reportId).toBe("rpt_1");
    expect(r2.reportId).toBe("rpt_1");
    expect(postAttempts).toBe(1);
    expect(capture.headers?.get("x-botvis-report-token")?.length).toBeGreaterThanOrEqual(32);
    expect(capture.body?.logTail).toBe(preview.payload.logTail);

    // Receipt token stored in Botvis Secret Vault (NOT returned to UI)
    expect("vaultSecretName" in r1).toBe(false);
    expect(
      cp.vault.getSecretMetadata(`botvis/diagnostic-receipt/${preview.submissionId}`),
    ).not.toBeNull();

    // Withdraw MUST NOT mark withdrawn when cloud returns 503
    await expect(cp.appDiagnostics.withdrawReceipt(r1.receiptRef)).rejects.toThrow();
    expect(cp.appDiagnostics.listReceipts()[0]?.withdrawnAt).toBeNull();

    // Withdraw succeeds when cloud returns 204
    withdrawShouldFail = false;
    const withdrawn = await cp.appDiagnostics.withdrawReceipt(r1.receiptRef);
    expect(withdrawn.withdrawnAt).toBeTruthy();
  });

  it("enforces scope and remote developer authority guards on HTTP routes", async () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-devcenter-auth-"));
    tempDirs.push(dir);
    let currentSession = {
      sessionId: "sess_readonly",
      subject: "mobile-device-1",
      scopes: [AuthOrchestrationReadScope] as ReadonlyArray<string>,
    };
    const mockAuthLayer = Layer.succeed(EnvironmentAuth.EnvironmentAuth, {
      authenticateHttpRequest: () => Effect.succeed(currentSession),
    } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]);

    const product = composeExperimentalServerFeatures([BOTVIS_SERVER_FEATURE]);
    const cpLayer = makeBotvisControlPlaneLayer({
      dataDir: dir,
      disableAssetHubServer: true,
    });
    const appLayer = productHttpRoutesLayer.pipe(
      Layer.provideMerge(cpLayer),
      Layer.provideMerge(mockAuthLayer),
      Layer.provide(Layer.succeed(ServerProduct, product)),
    ) as unknown as Layer.Layer<never, never, HttpRouter.HttpRouter>;
    const webApp = HttpRouter.toWebHandler(appLayer);

    try {
      const privacyRes = await webApp.handler(
        new Request(
          `http://botvis.test${BOTVIS_HTTP_ROUTES.botStorePrivacyByListing.replace(":listingId", "lst_1")}`,
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ enabled: true }),
          },
        ),
      );
      expect(privacyRes.status).toBe(403);
      expect(((await privacyRes.json()) as { code?: string }).code).toBe("INSUFFICIENT_SCOPE");

      const confirmRes = await webApp.handler(
        new Request(`http://botvis.test${BOTVIS_HTTP_ROUTES.botStoreDiagnosticsConfirm}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ snapshotId: "snap_1" }),
        }),
      );
      expect(confirmRes.status).toBe(403);
      expect(((await confirmRes.json()) as { code?: string }).code).toBe("INSUFFICIENT_SCOPE");

      const devOverviewRes = await webApp.handler(
        new Request(`http://botvis.test${BOTVIS_HTTP_ROUTES.botStoreDeveloperOverview}`, {
          method: "GET",
        }),
      );
      expect(devOverviewRes.status).toBe(403);
      expect(((await devOverviewRes.json()) as { code?: string }).code).toBe(
        "REMOTE_DEVELOPER_AUTH_REQUIRED",
      );
    } finally {
      await webApp.dispose();
    }
  });
});
