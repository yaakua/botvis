import { describe, expect, it } from "vite-plus/test";

import { deriveWsBaseUrl, environmentEndpointUrl, normalizeHttpBaseUrl } from "./endpoint.ts";

describe("advertised endpoint helpers", () => {
  it("normalizes HTTP and WebSocket base URLs", () => {
    expect(normalizeHttpBaseUrl("https://example.com/path?x=1#hash")).toBe("https://example.com/");
    expect(normalizeHttpBaseUrl("wss://example.com/socket")).toBe("https://example.com/");
    expect(deriveWsBaseUrl("https://example.com/api")).toBe("wss://example.com/");
    expect(deriveWsBaseUrl("http://127.0.0.1:3773")).toBe("ws://127.0.0.1:3773/");
  });

  it("preserves path-routed relay machine prefixes across normalization and endpoint resolution", () => {
    expect(
      normalizeHttpBaseUrl("https://hk-relay.botvis.dev/m/bv-87383af72af4/pair?x=1#hash"),
    ).toBe("https://hk-relay.botvis.dev/m/bv-87383af72af4/");
    expect(deriveWsBaseUrl("https://hk-relay.botvis.dev/m/bv-87383af72af4")).toBe(
      "wss://hk-relay.botvis.dev/m/bv-87383af72af4/",
    );
    expect(
      environmentEndpointUrl(
        "https://hk-relay.botvis.dev/m/bv-87383af72af4/",
        "/.well-known/t3/environment",
      ),
    ).toBe("https://hk-relay.botvis.dev/m/bv-87383af72af4/.well-known/t3/environment");
  });
});
