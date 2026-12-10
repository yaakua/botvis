import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { DesktopBridge } from "@t3tools/contracts";

import {
  requestDesktopNotificationPermission,
  showDesktopNotification,
} from "./threadNotifications";

interface StubWindow {
  desktopBridge?: Partial<DesktopBridge>;
  isSecureContext?: boolean;
  focus: () => void;
}

describe("threadNotifications native bridge", () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const originalNotification = Object.getOwnPropertyDescriptor(globalThis, "Notification");

  const setStubWindow = (stub: StubWindow) => {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: stub,
    });
  };

  afterEach(() => {
    if (originalWindow) {
      Object.defineProperty(globalThis, "window", originalWindow);
    } else {
      Reflect.deleteProperty(globalThis, "window");
    }
    if (originalNotification) {
      Object.defineProperty(globalThis, "Notification", originalNotification);
    } else {
      Reflect.deleteProperty(globalThis, "Notification");
    }
    vi.restoreAllMocks();
  });

  it("prefers native bridge permission request when supported", async () => {
    const requestNotificationPermission = vi.fn().mockResolvedValue("granted");
    setStubWindow({
      desktopBridge: { requestNotificationPermission },
      isSecureContext: false,
      focus: vi.fn(),
    });

    const permission = await requestDesktopNotificationPermission();

    expect(permission).toBe("granted");
    expect(requestNotificationPermission).toHaveBeenCalledTimes(1);
  });

  it("falls back to Web Notification permission when native bridge is unsupported", async () => {
    const requestNotificationPermission = vi.fn().mockResolvedValue("unsupported");
    setStubWindow({
      desktopBridge: { requestNotificationPermission },
      isSecureContext: true,
      focus: vi.fn(),
    });
    const webRequestPermission = vi.fn().mockResolvedValue("granted");
    Object.defineProperty(globalThis, "Notification", {
      configurable: true,
      writable: true,
      value: { requestPermission: webRequestPermission },
    });

    const permission = await requestDesktopNotificationPermission();

    expect(permission).toBe("granted");
    expect(requestNotificationPermission).toHaveBeenCalledTimes(1);
    expect(webRequestPermission).toHaveBeenCalledTimes(1);
  });

  it("delivers via native bridge, routes clicks, and closes cleanly", () => {
    const clickListeners = new Set<(id: string) => void>();
    const showNotification = vi.fn().mockResolvedValue(true);
    const closeNotification = vi.fn().mockResolvedValue(undefined);
    const revealWindow = vi.fn().mockResolvedValue(undefined);
    const focus = vi.fn();
    const onNotificationClick = vi.fn((listener: (id: string) => void) => {
      clickListeners.add(listener);
      return () => {
        clickListeners.delete(listener);
      };
    });
    setStubWindow({
      desktopBridge: {
        showNotification,
        closeNotification,
        revealWindow,
        onNotificationClick,
      },
      focus,
    });

    const onClick = vi.fn();
    const handle = showDesktopNotification({
      tag: "tag-1",
      title: "Thread completed",
      body: "Build finished",
      silent: true,
      onClick,
    });

    expect(handle).not.toBeNull();
    expect(showNotification).toHaveBeenCalledWith({
      id: "tag-1",
      title: "Thread completed",
      body: "Build finished",
      silent: true,
    });

    for (const listener of clickListeners) listener("other-tag");
    expect(onClick).not.toHaveBeenCalled();

    for (const listener of clickListeners) listener("tag-1");
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledTimes(1);
    expect(revealWindow).toHaveBeenCalledTimes(1);
    expect(closeNotification).toHaveBeenCalledWith("tag-1");
    expect(clickListeners.size).toBe(0);
  });

  it("closes native notification and unsubscribes click listener via handle.close()", () => {
    const clickListeners = new Set<(id: string) => void>();
    const closeNotification = vi.fn().mockResolvedValue(undefined);
    setStubWindow({
      desktopBridge: {
        showNotification: vi.fn().mockResolvedValue(true),
        closeNotification,
        revealWindow: vi.fn().mockResolvedValue(undefined),
        onNotificationClick: (listener) => {
          clickListeners.add(listener);
          return () => {
            clickListeners.delete(listener);
          };
        },
      },
      focus: vi.fn(),
    });

    const handle = showDesktopNotification({
      tag: "tag-2",
      title: "Approval needed",
    });

    expect(clickListeners.size).toBe(1);
    handle?.close();
    expect(clickListeners.size).toBe(0);
    expect(closeNotification).toHaveBeenCalledWith("tag-2");
  });
});
