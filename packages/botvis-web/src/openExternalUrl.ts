import { readLocalApi } from "~/localApi";

const SAFE_EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

function normalizeSafeExternalUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const base =
      typeof window !== "undefined" && typeof window.location?.href === "string"
        ? window.location.href
        : "http://127.0.0.1/";
    const parsed = new URL(trimmed, base);
    if (!SAFE_EXTERNAL_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

function hasDesktopBridge(): boolean {
  return typeof window !== "undefined" && Boolean(window.desktopBridge);
}

/**
 * Reserves a browser tab synchronously inside a click handler before an async
 * API call (such as OAuth start or checkout creation) so web popup blockers do
 * not reject the eventual navigation. Returns null on desktop where external
 * URLs open through the native OS shell bridge instead of browser popups.
 */
export function reserveBrowserPopup(): Window | null {
  if (typeof window === "undefined" || hasDesktopBridge() || typeof window.open !== "function") {
    return null;
  }
  try {
    const popup = window.open("", "_blank");
    if (popup) {
      try {
        popup.opener = null;
      } catch {
        // Ignore read-only opener implementations.
      }
    }
    return popup;
  } catch {
    return null;
  }
}

export function closeReservedPopup(popup: Window | null | undefined): void {
  if (!popup) return;
  try {
    if (!popup.closed) {
      popup.close();
    }
  } catch {
    // Ignore cross-origin or already-closed popup errors.
  }
}

/**
 * Opens an external URL in the user's system browser on desktop (Wails/Electron
 * via localApi.shell.openExternal) or in a new browser tab on web. Returns true
 * when the browser launch succeeded and false when rejected/blocked.
 */
export async function openExternalUrl(
  url: string,
  options?: { readonly pendingWindow?: Window | null | undefined },
): Promise<boolean> {
  const safeUrl = normalizeSafeExternalUrl(url);
  if (!safeUrl) {
    closeReservedPopup(options?.pendingWindow);
    return false;
  }

  if (typeof window === "undefined") {
    return false;
  }

  if (hasDesktopBridge()) {
    closeReservedPopup(options?.pendingWindow);
    try {
      const shell = readLocalApi()?.shell;
      if (shell?.openExternal) {
        await shell.openExternal(safeUrl);
        return true;
      }
      if (window.desktopBridge?.openExternal) {
        return Boolean(await window.desktopBridge.openExternal(safeUrl));
      }
      return false;
    } catch {
      return false;
    }
  }

  const pendingWindow = options?.pendingWindow;
  if (pendingWindow && !pendingWindow.closed) {
    try {
      pendingWindow.location.href = safeUrl;
      return true;
    } catch {
      closeReservedPopup(pendingWindow);
    }
  }

  if (typeof window.open !== "function") {
    return false;
  }
  try {
    const opened = window.open(safeUrl, "_blank", "noopener,noreferrer");
    return Boolean(opened);
  } catch {
    return false;
  }
}
