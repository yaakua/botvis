// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { BOTVIS_HTTP_ROUTES } from "@botvis/contracts";
import * as Layer from "effect/Layer";
import { HttpRouter } from "effect/http";
import {
  ServerProduct,
  composeExperimentalServerFeatures,
  productHttpRoutesLayer,
} from "../../../apps/server/src/extensionApi.ts";
import { makeBotvisControlPlaneLayer } from "./runtime.ts";
import { BOTVIS_SERVER_FEATURE } from "./serverFeature.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    NodeFS.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Botvis asset content streaming (Range & HEAD)", () => {
  it("serves GET, HEAD, 206 Partial Content byte ranges, and 416 for staging assets", async () => {
    const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-media-range-"));
    tempDirs.push(baseDir);
    const stateDir = NodePath.join(baseDir, "state");
    NodeFS.mkdirSync(stateDir, { recursive: true });

    const product = composeExperimentalServerFeatures([BOTVIS_SERVER_FEATURE]);
    const cpLayer = makeBotvisControlPlaneLayer({ dataDir: stateDir });
    const appLayer = productHttpRoutesLayer.pipe(
      Layer.provideMerge(cpLayer),
      Layer.provide(Layer.succeed(ServerProduct, product)),
    ) as unknown as Layer.Layer<never, never, HttpRouter.HttpRouter>;
    const webApp = HttpRouter.toWebHandler(appLayer);

    try {
      const sampleBytes = Buffer.from("0123456789abcdefghijklmnopqrstuvwxyz", "utf8");
      const createRes = await webApp.handler(
        new Request(`http://botvis.test${BOTVIS_HTTP_ROUTES.assets}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title: "demo_clip.mp4",
            kind: "video",
            lifecycle: "staging",
            mimeType: "video/mp4",
            base64Data: sampleBytes.toString("base64"),
          }),
        }),
      );
      expect(createRes.status).toBe(201);
      const { asset } = (await createRes.json()) as { asset: { id: string } };
      const contentPath = BOTVIS_HTTP_ROUTES.assetContent.replace(":assetId", asset.id);
      const contentUrl = `http://botvis.test${contentPath}`;

      // 1. Standard GET includes Accept-Ranges, Content-Length, and non-doubled filename
      const fullRes = await webApp.handler(new Request(contentUrl, { method: "GET" }));
      expect(fullRes.status).toBe(200);
      expect(fullRes.headers.get("accept-ranges")).toBe("bytes");
      expect(fullRes.headers.get("content-length")).toBe(String(sampleBytes.length));
      expect(fullRes.headers.get("content-type")).toBe("video/mp4");
      expect(fullRes.headers.get("content-disposition")).toContain("demo_clip.mp4");
      expect(fullRes.headers.get("content-disposition")).not.toContain("demo_clip.mp4.mp4");
      expect(await fullRes.text()).toBe(sampleBytes.toString("utf8"));

      // 2. WebKit / AVFoundation initial 2-byte Range probe (bytes=0-1)
      const probeRes = await webApp.handler(
        new Request(contentUrl, { method: "GET", headers: { range: "bytes=0-1" } }),
      );
      expect(probeRes.status).toBe(206);
      expect(probeRes.headers.get("content-range")).toBe(`bytes 0-1/${sampleBytes.length}`);
      expect(probeRes.headers.get("content-length")).toBe("2");
      expect(await probeRes.text()).toBe("01");

      // 3. Mid-stream slice Range
      const sliceRes = await webApp.handler(
        new Request(contentUrl, { method: "GET", headers: { range: "bytes=10-15" } }),
      );
      expect(sliceRes.status).toBe(206);
      expect(sliceRes.headers.get("content-range")).toBe(`bytes 10-15/${sampleBytes.length}`);
      expect(await sliceRes.text()).toBe("abcdef");

      // 4. HEAD returns headers with empty body
      const headRes = await webApp.handler(new Request(contentUrl, { method: "HEAD" }));
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get("accept-ranges")).toBe("bytes");
      expect(headRes.headers.get("content-length")).toBe(String(sampleBytes.length));
      expect((await headRes.arrayBuffer()).byteLength).toBe(0);

      // 5. Out-of-bounds Range returns 416
      const invalidRes = await webApp.handler(
        new Request(contentUrl, { method: "GET", headers: { range: "bytes=999-1000" } }),
      );
      expect(invalidRes.status).toBe(416);
      expect(invalidRes.headers.get("content-range")).toBe(`bytes */${sampleBytes.length}`);
    } finally {
      await webApp.dispose();
    }
  });
});
