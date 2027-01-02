// @effect-diagnostics nodeBuiltinImport:off - loads the embedded Wails desktop bridge script for external browser opening regression tests.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeVM from "node:vm";

import { describe, expect, it, vi } from "@effect/vitest";

const WAILS_BRIDGE_SCRIPT_PATH = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../../../../desktop-wails/assets/wails-desktop-bridge.js",
);

function loadWailsBridge() {
  const fetchMock = vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => true,
  }));
  const clickListeners: Array<(event: Record<string, unknown>) => void> = [];
  const nativeWindowOpen = vi.fn(() => null);

  class FakeElement {
    readonly attributes: Record<string, string>;
    constructor(attributes: Record<string, string> = {}) {
      this.attributes = attributes;
    }
    getAttribute(name: string) {
      return name in this.attributes ? this.attributes[name]! : null;
    }
    hasAttribute(name: string) {
      return name in this.attributes;
    }
    closest(selector: string) {
      return selector === "a[href]" && this.hasAttribute("href") ? this : null;
    }
  }

  const sandboxWindow: Record<string, unknown> = {
    __BOTVIS_WAILS_INIT__: { platform: "darwin" },
    location: {
      href: "wails://wails.localhost/#/botvis",
      origin: "wails://wails.localhost",
      pathname: "/",
      hash: "#/botvis",
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    navigator: { platform: "MacIntel" },
    open: nativeWindowOpen,
  };
  sandboxWindow.top = sandboxWindow;

  const bridgeSource = NodeFS.readFileSync(WAILS_BRIDGE_SCRIPT_PATH, "utf8");
  const context = NodeVM.createContext({
    window: sandboxWindow,
    document: {
      addEventListener: (type: string, listener: (event: Record<string, unknown>) => void) => {
        if (type === "click") clickListeners.push(listener);
      },
    },
    Element: FakeElement,
    navigator: sandboxWindow.navigator,
    Event,
    URL,
    Headers,
    Request,
    console,
    fetch: fetchMock,
  });
  NodeVM.runInContext(bridgeSource, context);

  return {
    sandboxWindow,
    fetchMock,
    nativeWindowOpen,
    clickListeners,
    FakeElement,
  };
}

describe("wails-desktop-bridge external URL routing", () => {
  it("routes window.open for external http(s) URLs to Wails openExternal IPC", async () => {
    const { sandboxWindow, fetchMock, nativeWindowOpen } = loadWailsBridge();
    const openFn = sandboxWindow.open as (
      url?: string,
      target?: string,
      features?: string,
    ) => unknown;

    openFn("https://botvis.dev/auth/desktop?method=google", "_blank", "noopener,noreferrer");

    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    const [requestUrl, requestInit] = fetchMock.mock.calls[0] as unknown as [
      string,
      { body?: string },
    ];
    expect(requestUrl).toBe("/__botvis_desktop_ipc/openExternal");
    expect(JSON.parse(requestInit.body ?? "{}")).toEqual({
      url: "https://botvis.dev/auth/desktop?method=google",
    });
    expect(nativeWindowOpen).not.toHaveBeenCalled();
  });

  it("ignores unsafe schemes in window.open and delegates blank popups to native open", () => {
    const { sandboxWindow, fetchMock, nativeWindowOpen } = loadWailsBridge();
    const openFn = sandboxWindow.open as (
      url?: string,
      target?: string,
      features?: string,
    ) => unknown;

    openFn("javascript:alert(1)", "_blank");
    openFn("", "_blank");

    expect(fetchMock).not.toHaveBeenCalled();
    expect(nativeWindowOpen).toHaveBeenCalledTimes(2);
  });

  it("routes unhandled <a target='_blank'> clicks to Wails openExternal IPC", async () => {
    const { fetchMock, clickListeners, FakeElement } = loadWailsBridge();
    expect(clickListeners.length).toBeGreaterThan(0);

    const anchor = new FakeElement({
      href: "https://botvis.dev/checkout/order-123",
      target: "_blank",
    });
    const preventDefault = vi.fn();
    for (const listener of clickListeners) {
      listener({
        defaultPrevented: false,
        button: 0,
        target: anchor,
        preventDefault,
      });
    }

    expect(preventDefault).toHaveBeenCalledOnce();
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    const [requestUrl, requestInit] = fetchMock.mock.calls[0] as unknown as [
      string,
      { body?: string },
    ];
    expect(requestUrl).toBe("/__botvis_desktop_ipc/openExternal");
    expect(JSON.parse(requestInit.body ?? "{}")).toEqual({
      url: "https://botvis.dev/checkout/order-123",
    });
  });

  it("does not intercept <a target='_blank'> clicks already prevented by React handlers", () => {
    const { fetchMock, clickListeners, FakeElement } = loadWailsBridge();
    const anchor = new FakeElement({
      href: "https://botvis.dev/docs",
      target: "_blank",
    });
    const preventDefault = vi.fn();
    for (const listener of clickListeners) {
      listener({
        defaultPrevented: true,
        button: 0,
        target: anchor,
        preventDefault,
      });
    }

    expect(preventDefault).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
