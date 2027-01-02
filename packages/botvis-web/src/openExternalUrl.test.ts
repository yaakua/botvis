import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const openExternalMock = vi.fn<(url: string) => Promise<void>>();
const readLocalApiMock = vi.fn<
  () => { shell: { openExternal: typeof openExternalMock } } | undefined
>(() => ({
  shell: { openExternal: openExternalMock },
}));

vi.mock("~/localApi", () => ({
  readLocalApi: () => readLocalApiMock(),
}));

import { closeReservedPopup, openExternalUrl, reserveBrowserPopup } from "./openExternalUrl.ts";

describe("openExternalUrl", () => {
  const originalWindow = globalThis.window;

  afterEach(() => {
    openExternalMock.mockReset();
    readLocalApiMock.mockReset();
    readLocalApiMock.mockImplementation(() => ({
      shell: { openExternal: openExternalMock },
    }));
    Object.defineProperty(globalThis, "window", {
      value: originalWindow,
      configurable: true,
      writable: true,
    });
  });

  it("opens external URLs through localApi.shell.openExternal on desktop without reserving a browser tab", async () => {
    const windowOpen = vi.fn();
    openExternalMock.mockResolvedValue(undefined);
    Object.defineProperty(globalThis, "window", {
      value: {
        desktopBridge: { openExternal: vi.fn().mockResolvedValue(true) },
        open: windowOpen,
      },
      configurable: true,
      writable: true,
    });

    const reserved = reserveBrowserPopup();
    expect(reserved).toBeNull();
    expect(windowOpen).not.toHaveBeenCalled();

    const opened = await openExternalUrl("https://botvis.dev/auth/desktop?method=google", {
      pendingWindow: reserved,
    });
    expect(opened).toBe(true);
    expect(openExternalMock).toHaveBeenCalledWith("https://botvis.dev/auth/desktop?method=google");
    expect(windowOpen).not.toHaveBeenCalled();
  });

  it("returns false when desktop openExternal fails instead of silently succeeding", async () => {
    openExternalMock.mockRejectedValue(new Error("open failed"));
    Object.defineProperty(globalThis, "window", {
      value: {
        desktopBridge: { openExternal: vi.fn().mockResolvedValue(false) },
        open: vi.fn(),
      },
      configurable: true,
      writable: true,
    });

    const opened = await openExternalUrl("https://botvis.dev/auth/desktop?method=google");
    expect(opened).toBe(false);
  });

  it("reserves a blank tab before async work in web browsers and navigates it once the URL is ready", async () => {
    const fakePopup = {
      closed: false,
      opener: {} as unknown,
      location: { href: "about:blank" },
      close: vi.fn(),
    };
    const windowOpen = vi.fn().mockReturnValue(fakePopup);
    Object.defineProperty(globalThis, "window", {
      value: {
        open: windowOpen,
      },
      configurable: true,
      writable: true,
    });

    const reserved = reserveBrowserPopup();
    expect(reserved).toBe(fakePopup);
    expect(windowOpen).toHaveBeenCalledWith("", "_blank");
    expect(fakePopup.opener).toBeNull();

    const opened = await openExternalUrl("https://botvis.dev/auth/desktop?method=google", {
      pendingWindow: reserved,
    });
    expect(opened).toBe(true);
    expect(fakePopup.location.href).toBe("https://botvis.dev/auth/desktop?method=google");
    expect(openExternalMock).not.toHaveBeenCalled();
  });

  it("returns false when web browser popup blocker rejects window.open", async () => {
    const windowOpen = vi.fn().mockReturnValue(null);
    Object.defineProperty(globalThis, "window", {
      value: {
        open: windowOpen,
      },
      configurable: true,
      writable: true,
    });

    const opened = await openExternalUrl("https://botvis.dev/auth/desktop?method=google");
    expect(opened).toBe(false);
    expect(windowOpen).toHaveBeenCalledWith(
      "https://botvis.dev/auth/desktop?method=google",
      "_blank",
      "noopener,noreferrer",
    );
  });

  it("rejects unsafe schemes and closes any reserved popup on abort", async () => {
    const close = vi.fn();
    const fakePopup = { closed: false, close } as unknown as Window;
    Object.defineProperty(globalThis, "window", {
      value: { open: vi.fn() },
      configurable: true,
      writable: true,
    });

    expect(await openExternalUrl("javascript:alert(1)", { pendingWindow: fakePopup })).toBe(false);
    expect(close).toHaveBeenCalledOnce();

    close.mockClear();
    closeReservedPopup(fakePopup);
    expect(close).toHaveBeenCalledOnce();
  });
});
