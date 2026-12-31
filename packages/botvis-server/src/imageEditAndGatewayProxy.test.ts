import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { resolveImageEditSourcesForTool } from "./imageEditInput.ts";
import { BotvisGatewayService } from "./gatewayAccount.ts";
import type { BotvisControlPlane } from "./runtime.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

describe("botvis_generate_image smart reference image resolution", () => {
  it("passes directly reachable public URLs (like img.pddpic.com) without redundant download", async () => {
    const calls: Array<{ url: string; method: string }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), method: init?.method ?? "GET" });
      return new Response(null, {
        status: 200,
        headers: { "content-type": "image/jpeg" },
      });
    };

    const res = await resolveImageEditSourcesForTool(
      { imageUrl: "https://img.pddpic.com/gaudit-image/sample.jpeg" },
      mockFetch,
    );

    expect(calls).toEqual([
      { url: "https://img.pddpic.com/gaudit-image/sample.jpeg", method: "HEAD" },
    ]);
    expect(res.sources).toEqual(["https://img.pddpic.com/gaudit-image/sample.jpeg"]);
    expect(res.strategies).toEqual([{ input: "img.pddpic.com", strategy: "direct_url" }]);
  });

  it("auto-downloads and encodes as data URL when HEAD is blocked (403/hotlink)", async () => {
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
    const mockFetch: typeof fetch = async (_input, init) => {
      if ((init?.method ?? "GET") === "HEAD") {
        return new Response("forbidden", { status: 403 });
      }
      return new Response(pngBytes, {
        status: 200,
        headers: { "content-type": "image/png" },
      });
    };

    const res = await resolveImageEditSourcesForTool(
      { imageUrl: "https://protected.example.com/item.png" },
      mockFetch,
    );

    expect(res.sources).toEqual([`data:image/png;base64,${pngBytes.toString("base64")}`]);
    expect(res.strategies).toEqual([
      { input: "protected.example.com", strategy: "downloaded_data_url" },
    ]);
  });

  it("reads local referenceImagePath and encodes as data URL, while blocking private imageUrl", async () => {
    const dir = makeTempDir("botvis-img-ref-");
    const jpgPath = NodePath.join(dir, "main.jpg");
    const jpgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    NodeFS.writeFileSync(jpgPath, jpgBytes);

    const localRes = await resolveImageEditSourcesForTool({ referenceImagePath: jpgPath });
    expect(localRes.sources).toEqual([`data:image/jpeg;base64,${jpgBytes.toString("base64")}`]);
    expect(localRes.strategies).toEqual([{ input: "main.jpg", strategy: "local_file_data_url" }]);

    await expect(
      resolveImageEditSourcesForTool({ imageUrl: "http://127.0.0.1:18004/image?src=a" }),
    ).rejects.toThrow(/referenceImagePath/u);
  });
});

describe("gateway.proxyAuthenticatedMcp", () => {
  it("forwards /mcp/pdd using signed-in Botvis gateway credentials and blocks disallowed paths", async () => {
    const meta = new Map<string, string>();
    const secrets = new Map<string, string>();
    const fakeCp = {
      store: {
        getMeta: (k: string) => meta.get(k) ?? null,
        setMeta: (k: string, v: string) => void meta.set(k, v),
      },
      vault: {
        upsertSecret: (input: { key: string; value: string }) =>
          void secrets.set(input.key, input.value),
        resolveSecretForRuntime: (input: { secretRef: string }) => {
          const key = input.secretRef.replace(/^secret:\/\//u, "");
          const value = secrets.get(key);
          if (!value) throw new Error("missing");
          return { value };
        },
        getSecretMetadata: (key: string) => (secrets.has(key) ? { key } : null),
      },
      publishDomainEvent: () => {},
    } as unknown as BotvisControlPlane;

    let capturedAuth = "";
    let capturedUrl = "";
    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      const headers = new Headers(init?.headers);
      capturedAuth = headers.get("Authorization") ?? "";
      if (capturedUrl.endsWith("/v1/me/profile")) {
        return new Response(
          JSON.stringify({
            user: { id: "u1", name: "Test", role: "user" },
            wallet: { balanceCredits: 500 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { content: [{ type: "text", text: '{"items":[]}' }] },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const gateway = new BotvisGatewayService(fakeCp, { fetchImpl: mockFetch });
    await gateway.connectPersonalApiKey("sk-botvis-test-user-key-12345");
    const res = await gateway.proxyAuthenticatedMcp({
      subpath: "/mcp/pdd",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "pdd_list_categories", arguments: {} },
      }),
    });
    expect(res.status).toBe(200);
    expect(capturedUrl).toBe("https://tokenapi.youidian.com/mcp/pdd");
    expect(capturedAuth).toBe("Bearer sk-botvis-test-user-key-12345");

    await expect(
      gateway.proxyAuthenticatedMcp({ subpath: "/v1/admin/secret", body: "{}" }),
    ).rejects.toThrow(/不允许代理/u);
  });
});
