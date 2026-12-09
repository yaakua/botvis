import { describe, expect, it } from "vite-plus/test";

import { buildPairingUrl, extractPairingUrlFromQrPayload, parsePairingUrl } from "./pairing";

describe("buildPairingUrl", () => {
  it("uses HTTP for a schemeless IP address", () => {
    expect(buildPairingUrl("192.168.1.100:3773", "pairing-token")).toBe(
      "http://192.168.1.100:3773/#token=pairing-token",
    );
  });

  it("keeps HTTPS as the default for a schemeless hostname", () => {
    expect(buildPairingUrl("remote.example.com", "pairing-token")).toBe(
      "https://remote.example.com/#token=pairing-token",
    );
  });

  it("preserves an explicit scheme for an IP address", () => {
    expect(buildPairingUrl("https://192.168.1.100:3773", "pairing-token")).toBe(
      "https://192.168.1.100:3773/#token=pairing-token",
    );
  });

  it("preserves path-routed public relay prefixes", () => {
    expect(buildPairingUrl("https://hk.relay.botvis.dev/m/machine-123", "pairing-token")).toBe(
      "https://hk.relay.botvis.dev/m/machine-123#token=pairing-token",
    );
    expect(buildPairingUrl("hk.relay.botvis.dev/m/machine-123", "pairing-token")).toBe(
      "https://hk.relay.botvis.dev/m/machine-123#token=pairing-token",
    );
  });
});

describe("extractPairingUrlFromQrPayload", () => {
  it("unwraps mobile deep links that carry an encoded pairing url for botvis and t3code schemes", () => {
    expect(
      extractPairingUrlFromQrPayload(
        "t3code://pair?pairingUrl=https%3A%2F%2Fremote.example.com%2Fpair%23token%3Dpairing-token",
      ),
    ).toBe("https://remote.example.com/pair#token=pairing-token");
    expect(
      extractPairingUrlFromQrPayload(
        "botvis://pair?pairingUrl=https%3A%2F%2Fhk.relay.botvis.dev%2Fm%2Fmachine-123%23token%3Dpairing-token",
      ),
    ).toBe("https://hk.relay.botvis.dev/m/machine-123#token=pairing-token");
    expect(
      extractPairingUrlFromQrPayload(
        "botvis-dev://pair?pairingUrl=http%3A%2F%2F192.168.1.100%3A3773%2F%23token%3Dpairing-token",
      ),
    ).toBe("http://192.168.1.100:3773/#token=pairing-token");
  });
});

describe("parsePairingUrl", () => {
  it("reads hosted pairing links into backend host fields", () => {
    expect(
      parsePairingUrl(
        "https://app.botvis.dev/pair?host=https%3A%2F%2Fdesktop.tailnet.ts.net%2F#token=pairing-token",
      ),
    ).toEqual({
      host: "https://desktop.tailnet.ts.net",
      code: "pairing-token",
    });
  });

  it("strips /pair on root pairing URLs while keeping root path behavior intact", () => {
    expect(parsePairingUrl("http://192.168.1.100:3773/pair#token=pairing-token")).toEqual({
      host: "http://192.168.1.100:3773",
      code: "pairing-token",
    });
    expect(parsePairingUrl("https://desktop.tailnet.ts.net/#token=pairing-token")).toEqual({
      host: "https://desktop.tailnet.ts.net",
      code: "pairing-token",
    });
  });

  it("preserves path prefixes for path-routed public relay URLs", () => {
    expect(
      parsePairingUrl("https://hk.relay.botvis.dev/m/machine-123#token=pairing-token"),
    ).toEqual({
      host: "https://hk.relay.botvis.dev/m/machine-123",
      code: "pairing-token",
    });
    expect(
      parsePairingUrl("https://hk.relay.botvis.dev/m/machine-123/#token=pairing-token"),
    ).toEqual({
      host: "https://hk.relay.botvis.dev/m/machine-123",
      code: "pairing-token",
    });
    expect(
      parsePairingUrl("https://hk.relay.botvis.dev/m/machine-123/pair#token=pairing-token"),
    ).toEqual({
      host: "https://hk.relay.botvis.dev/m/machine-123",
      code: "pairing-token",
    });
    expect(
      parsePairingUrl(
        "https://app.botvis.dev/pair?host=https%3A%2F%2Fhk.relay.botvis.dev%2Fm%2Fmachine-123%2F#token=pairing-token",
      ),
    ).toEqual({
      host: "https://hk.relay.botvis.dev/m/machine-123",
      code: "pairing-token",
    });
  });
});
