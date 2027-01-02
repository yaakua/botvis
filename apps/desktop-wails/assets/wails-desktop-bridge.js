(() => {
  "use strict";

  const init = (typeof window !== "undefined" && window.__BOTVIS_WAILS_INIT__) || {};
  const bridgeNonce = typeof init.nonce === "string" ? init.nonce : "";
  if (init && typeof init === "object") {
    try {
      delete init.nonce;
    } catch {}
  }

  const listeners = {
    notificationBadgeClear: new Set(),
    notificationClick: new Set(),
    trayUnreadItemClick: new Set(),
    trackpadScrollBegin: new Set(),
    trackpadScrollEnd: new Set(),
    sshPasswordPrompt: new Set(),
    sshPasswordPromptSettled: new Set(),
    menuAction: new Set(),
    snapShotEvent: new Set(),
    quitShortcut: new Set(),
    windowFullscreen: new Set(),
    updateState: new Set(),
    webLinkOpen: new Set(),
    appActivationRequest: new Set(),
    previewTunnelAccessRequest: new Set(),
    previewPortForwards: new Set(),
    previewAnnotationVoiceEvent: new Set(),
    previewStateChange: new Set(),
    previewPointerEvent: new Set(),
    previewOpenLink: new Set(),
    previewFindResult: new Set(),
    previewRecordingInput: new Set(),
  };

  function subscribe(set, fn) {
    if (typeof fn !== "function") {
      return () => {};
    }
    set.add(fn);
    return () => {
      set.delete(fn);
    };
  }

  function emit(set, ...args) {
    for (const fn of Array.from(set)) {
      try {
        fn(...args);
      } catch (err) {
        console.error("[botvis-wails-bridge] listener error:", err);
      }
    }
  }

  let updateEventSource = null;

  function shouldSkipWailsUpdateSSE() {
    if (clientPlatform !== "win32") return false;
    try {
      const host =
        typeof window !== "undefined" &&
        window.location &&
        typeof window.location.hostname === "string"
          ? window.location.hostname.toLowerCase()
          : "";
      return host === "wails.localhost";
    } catch {
      return false;
    }
  }

  function ensureUpdateEventSource() {
    if (
      updateEventSource !== null ||
      !bridgeNonce ||
      typeof window === "undefined" ||
      typeof window.EventSource !== "function" ||
      shouldSkipWailsUpdateSSE()
    ) {
      return;
    }
    const url = `/__botvis_desktop_ipc/updateEvents?nonce=${encodeURIComponent(bridgeNonce)}`;
    try {
      const es = new window.EventSource(url);
      es.onmessage = (event) => {
        try {
          const parsed = JSON.parse(event.data);
          if (parsed && typeof parsed === "object") {
            emit(listeners.updateState, parsed);
          }
        } catch {}
      };
      updateEventSource = es;
    } catch {}
  }

  function closeUpdateEventSourceIfUnused() {
    if (listeners.updateState.size === 0 && updateEventSource !== null) {
      try {
        updateEventSource.close();
      } catch {}
      updateEventSource = null;
    }
  }

  let sshEventSource = null;

  function ensureSshEventSource() {
    if (
      sshEventSource !== null ||
      !bridgeNonce ||
      typeof window === "undefined" ||
      typeof window.EventSource !== "function"
    ) {
      return;
    }
    const url = `/__botvis_desktop_ipc/sshEvents?nonce=${encodeURIComponent(bridgeNonce)}`;
    try {
      const es = new window.EventSource(url);
      es.onmessage = (event) => {
        try {
          const parsed = JSON.parse(event.data);
          if (!parsed || typeof parsed !== "object") return;
          if (parsed.type === "prompt" && parsed.request && typeof parsed.request === "object") {
            emit(listeners.sshPasswordPrompt, parsed.request);
          } else if (parsed.type === "settled" && typeof parsed.requestId === "string") {
            emit(listeners.sshPasswordPromptSettled, parsed.requestId);
          }
        } catch {}
      };
      sshEventSource = es;
    } catch {}
  }

  function closeSshEventSourceIfUnused() {
    if (
      listeners.sshPasswordPrompt.size === 0 &&
      listeners.sshPasswordPromptSettled.size === 0 &&
      sshEventSource !== null
    ) {
      try {
        sshEventSource.close();
      } catch {}
      sshEventSource = null;
    }
  }

  let localEnvironmentEnabled = init.localEnvironmentEnabled !== false;
  let fullscreenState = Boolean(init.fullscreen);
  let zoomFactor = typeof init.zoomFactor === "number" && init.zoomFactor > 0 ? init.zoomFactor : 1;
  const webBundleVersion =
    typeof init.webBundleVersion === "string" && init.webBundleVersion.trim()
      ? init.webBundleVersion.trim()
      : null;

  const clientPlatform =
    typeof init.clientPlatform === "string" && init.clientPlatform ? init.clientPlatform : "darwin";

  if (typeof document !== "undefined" && clientPlatform === "darwin") {
    const syncWindowControlInset = () => {
      if (document.documentElement) {
        document.documentElement.style.setProperty(
          "--desktop-window-controls-inset",
          `${90 / (zoomFactor || 1)}px`,
        );
      }
    };
    if (document.readyState === "loading") {
      window.addEventListener("DOMContentLoaded", syncWindowControlInset, { once: true });
    } else {
      syncWindowControlInset();
    }
    window.addEventListener("resize", syncWindowControlInset);
  }

  async function ipcPost(action, payload) {
    const headers = {
      "Content-Type": "application/json",
    };
    if (bridgeNonce) {
      headers["X-Botvis-Bridge-Nonce"] = bridgeNonce;
    }
    const response = await fetch(`/__botvis_desktop_ipc/${encodeURIComponent(action)}`, {
      method: "POST",
      headers,
      credentials: "same-origin",
      body: payload === undefined ? "{}" : JSON.stringify(payload),
    });
    if (!response.ok) {
      let msg = `Desktop IPC ${action} failed with HTTP ${response.status}`;
      try {
        const errBody = await response.json();
        if (errBody && typeof errBody.error === "string" && errBody.error) {
          msg = errBody.error;
        }
      } catch {}
      throw new Error(msg);
    }
    if (response.status === 204) {
      return undefined;
    }
    const text = await response.text();
    if (!text) {
      return undefined;
    }
    return JSON.parse(text);
  }

  function decodeBase64ToBytes(b64) {
    if (!b64) return new Uint8Array(0);
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  }

  function encodeBytesToBase64(input) {
    const bytes =
      input instanceof Uint8Array
        ? input
        : ArrayBuffer.isView(input)
          ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
          : input instanceof ArrayBuffer
            ? new Uint8Array(input)
            : new Uint8Array(0);
    if (bytes.length === 0) return "";
    const chunkSize = 0x8000;
    const chunks = [];
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize)));
    }
    return btoa(chunks.join(""));
  }

  function showDomContextMenu(items, position) {
    if (
      typeof document === "undefined" ||
      !document.body ||
      !Array.isArray(items) ||
      items.length === 0
    ) {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      const existing = document.getElementById("__botvis-wails-context-menu");
      if (existing) existing.remove();

      const overlay = document.createElement("div");
      overlay.id = "__botvis-wails-context-menu";
      overlay.style.cssText = "position:fixed;inset:0;z-index:2147483647;background:transparent;";

      const isDark = document.documentElement.classList.contains("dark");
      const menuStack = [];

      let settled = false;
      const close = (result) => {
        if (settled) return;
        settled = true;
        window.removeEventListener("keydown", onKeyDown, true);
        overlay.remove();
        resolve(result);
      };

      const closeMenusFromLevel = (level) => {
        while (menuStack.length > level) {
          const popped = menuStack.pop();
          if (popped) popped.remove();
        }
      };

      const onKeyDown = (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          if (menuStack.length > 1) {
            closeMenusFromLevel(menuStack.length - 1);
            return;
          }
          close(null);
        }
      };
      window.addEventListener("keydown", onKeyDown, true);
      overlay.addEventListener("mousedown", (e) => {
        if (e.target === overlay) close(null);
      });

      const openMenu = (entries, preferredX, preferredY, level, triggerRect) => {
        closeMenusFromLevel(level);

        const menu = document.createElement("div");
        menu.setAttribute("role", "menu");
        menu.style.cssText = [
          "position:fixed",
          "min-width:180px",
          "max-width:300px",
          "max-height:calc(100vh - 16px)",
          "overflow-y:auto",
          "padding:4px",
          "border-radius:8px",
          "box-shadow:0 10px 30px rgba(0,0,0,0.28)",
          "font:13px/1.4 -apple-system,BlinkMacSystemFont,system-ui,sans-serif",
          isDark
            ? "background:#1e1e20;color:#f4f4f5;border:1px solid rgba(255,255,255,0.12);"
            : "background:#ffffff;color:#18181b;border:1px solid rgba(0,0,0,0.12);",
        ].join(";");
        menu.style.left = `${preferredX}px`;
        menu.style.top = `${preferredY}px`;

        for (const item of entries) {
          if (!item || typeof item !== "object") continue;
          if (item.separatorBefore && menu.children.length > 0) {
            const sep = document.createElement("div");
            sep.style.cssText = isDark
              ? "height:1px;margin:4px 6px;background:rgba(255,255,255,0.1);"
              : "height:1px;margin:4px 6px;background:rgba(0,0,0,0.08);";
            menu.appendChild(sep);
          }
          if (item.header) {
            const hdr = document.createElement("div");
            hdr.textContent = String(item.label || "");
            hdr.style.cssText =
              "padding:4px 10px;font-size:11px;font-weight:600;opacity:0.6;user-select:none;";
            menu.appendChild(hdr);
            continue;
          }
          const hasChildren = Array.isArray(item.children) && item.children.length > 0;
          const btn = document.createElement("button");
          btn.type = "button";
          btn.disabled = Boolean(item.disabled);
          btn.style.cssText = [
            "display:flex",
            "align-items:center",
            "justify-content:space-between",
            "gap:12px",
            "width:100%",
            "padding:6px 10px",
            "border:0",
            "border-radius:5px",
            "background:transparent",
            "text-align:left",
            "font:inherit",
            item.disabled ? "opacity:0.4;cursor:default;" : "cursor:pointer;",
            !hasChildren && item.destructive ? "color:#ef4444;" : "color:inherit;",
          ].join(";");
          const labelSpan = document.createElement("span");
          labelSpan.textContent = `${item.checked ? "✓ " : ""}${String(item.label || item.id || "")}`;
          btn.appendChild(labelSpan);
          if (item.detail) {
            const detailSpan = document.createElement("span");
            detailSpan.textContent = String(item.detail);
            detailSpan.style.cssText = "font-size:11px;opacity:0.6;";
            btn.appendChild(detailSpan);
          }
          if (hasChildren) {
            const chevron = document.createElement("span");
            chevron.textContent = "›";
            chevron.style.cssText = "font-size:14px;line-height:1;opacity:0.6;";
            btn.appendChild(chevron);
          }
          if (!item.disabled) {
            btn.addEventListener("mouseenter", () => {
              btn.style.background = isDark ? "rgba(255,255,255,0.1)" : "rgba(0,0,0,0.06)";
              if (hasChildren) {
                const rect = btn.getBoundingClientRect();
                openMenu(item.children, rect.right + 4, rect.top, level + 1, rect);
              } else {
                closeMenusFromLevel(level + 1);
              }
            });
            btn.addEventListener("mouseleave", () => {
              btn.style.background = "transparent";
            });
            btn.addEventListener("click", (e) => {
              e.stopPropagation();
              if (hasChildren) {
                const rect = btn.getBoundingClientRect();
                openMenu(item.children, rect.right + 4, rect.top, level + 1, rect);
                return;
              }
              close(item.id);
            });
          }
          menu.appendChild(btn);
        }

        overlay.appendChild(menu);
        menuStack[level] = menu;

        const rect = menu.getBoundingClientRect();
        let left = preferredX;
        if (triggerRect && left + rect.width > window.innerWidth - 8) {
          left = Math.max(8, triggerRect.left - rect.width - 4);
        } else {
          left = Math.max(8, Math.min(left, window.innerWidth - rect.width - 8));
        }
        const top = Math.max(8, Math.min(preferredY, window.innerHeight - rect.height - 8));
        menu.style.left = `${left}px`;
        menu.style.top = `${top}px`;
      };

      const startX = position && typeof position.x === "number" ? position.x : 16;
      const startY = position && typeof position.y === "number" ? position.y : 16;
      document.body.appendChild(overlay);
      openMenu(items, startX, startY, 0, null);
    });
  }

  const noopPromiseVoid = () => Promise.resolve();
  const unavailableSnapShotState = {
    mode: "unavailable",
    shortcut: { kind: "both-shift-keys" },
    shortcutRegistered: false,
    shortcutMessage: null,
    message: "Screen capture shortcut is unavailable in Wails desktop mode.",
  };
  const unavailableWslState = {
    enabled: false,
    distro: null,
    available: false,
    wslOnly: false,
    distros: [],
    preflightError: null,
  };

  const desktopBridge = {
    // Sync getters
    getAppBranding: () => {
      if (init.branding && typeof init.branding === "object") {
        return init.branding;
      }
      return {
        baseName: "Botvis",
        stageLabel: "Alpha",
        displayName: "Botvis (Alpha)",
      };
    },
    getRelayTelemetryEnabled: () =>
      init.relayTelemetryEnabled === undefined ? false : init.relayTelemetryEnabled,
    getPathForFile: (file) => (file && typeof file.path === "string" ? file.path : ""),
    getClientPlatform: () => clientPlatform,
    getSystemLocale: () => {
      if (typeof init.systemLocale === "string" && init.systemLocale) {
        return init.systemLocale;
      }
      if (typeof navigator !== "undefined" && typeof navigator.language === "string") {
        return navigator.language;
      }
      return "en-US";
    },
    getPreferredSystemLanguages: () => {
      if (
        Array.isArray(init.preferredSystemLanguages) &&
        init.preferredSystemLanguages.length > 0
      ) {
        return init.preferredSystemLanguages.filter((item) => typeof item === "string");
      }
      if (
        typeof navigator !== "undefined" &&
        Array.isArray(navigator.languages) &&
        navigator.languages.length > 0
      ) {
        return navigator.languages.slice();
      }
      return ["en-US"];
    },
    getPrimaryPasteEnabled: () => init.primaryPasteEnabled !== false,
    getLocalEnvironmentBootstraps: () =>
      Array.isArray(init.localEnvironmentBootstraps) ? init.localEnvironmentBootstraps : [],
    getLocalEnvironmentEnabled: () => localEnvironmentEnabled,
    getWindowFullscreenState: () => fullscreenState,
    getWindowZoomFactor: () => zoomFactor,

    // Core async IPC methods
    restartAudioService: () => Promise.resolve(false),
    getNotificationPermission: () =>
      ipcPost("getNotificationPermission").then((res) =>
        res && typeof res.permission === "string" ? res.permission : "unsupported",
      ),
    requestNotificationPermission: () =>
      ipcPost("requestNotificationPermission").then((res) =>
        res && typeof res.permission === "string" ? res.permission : "unsupported",
      ),
    showNotification: (input) =>
      ipcPost("showNotification", input || {}).then((res) => Boolean(res && res.shown)),
    closeNotification: (id) =>
      ipcPost("closeNotification", { id: typeof id === "string" ? id : "" }).then(() => undefined),
    onNotificationClick: (listener) => subscribe(listeners.notificationClick, listener),
    setNotificationBadge: (badge) =>
      ipcPost("setNotificationBadge", badge || { count: 0, image: null }).then(() => undefined),
    onNotificationBadgeClear: (listener) => subscribe(listeners.notificationBadgeClear, listener),
    setTrayUnreadState: (state) =>
      ipcPost("setTrayUnreadState", state || { totalUnreadCount: 0, items: [] }).then(
        () => undefined,
      ),
    onTrayUnreadItemClick: (listener) => subscribe(listeners.trayUnreadItemClick, listener),
    setApplicationMenuState: (state) =>
      ipcPost("setApplicationMenuState", state || {}).then(() => undefined),
    setRunningTasksState: (state) =>
      ipcPost(
        "setRunningTasksState",
        state || { confirmQuitWithRunningTasks: false, tasks: [] },
      ).then(() => undefined),
    getInterruptedTasks: () => ipcPost("getInterruptedTasks"),
    clearInterruptedTasks: () => ipcPost("clearInterruptedTasks").then(() => undefined),
    onTrackpadScrollBegin: (listener) => subscribe(listeners.trackpadScrollBegin, listener),
    onTrackpadScrollEnd: (listener) => subscribe(listeners.trackpadScrollEnd, listener),
    revealWindow: () => ipcPost("revealWindow").then(() => undefined),
    openNewWindow: (route) => ipcPost("openNewWindow", { route }).then(() => undefined),
    setLocalEnvironmentEnabled: async (enabled) => {
      localEnvironmentEnabled = Boolean(enabled);
      await ipcPost("setLocalEnvironmentEnabled", { enabled: localEnvironmentEnabled });
    },
    getHostEnvironmentId: () => ipcPost("getHostEnvironmentId"),
    getLocalEnvironmentBearerToken: () => ipcPost("getLocalEnvironmentBearerToken"),
    getClientSettings: () => ipcPost("getClientSettings"),
    setClientSettings: (settings) => ipcPost("setClientSettings", settings).then(() => undefined),
    getConnectionCatalog: () => ipcPost("getConnectionCatalog"),
    setConnectionCatalog: async (catalog) => {
      const res = await ipcPost("setConnectionCatalog", { catalog });
      return Boolean(res);
    },
    discoverSshHosts: () => ipcPost("discoverSshHosts"),
    resolveSshHost: (alias) => ipcPost("resolveSshHost", { alias }),

    // SnapShot stubs
    requestSnapShotPermissions: noopPromiseVoid,
    getSnapShotState: () => Promise.resolve(unavailableSnapShotState),
    setupSnapShot: noopPromiseVoid,
    previewSnapShotConfig: () => Promise.resolve(null),
    applySnapShotConfig: () =>
      Promise.resolve({ backupPath: null, warning: "Unavailable in Wails desktop mode." }),
    checkSnapShotShortcut: () => Promise.resolve({ available: false, message: null }),
    setSnapShotShortcutSuppressed: noopPromiseVoid,
    listPendingSnapShots: () => Promise.resolve([]),
    readSnapShot: () => Promise.reject(new Error("SnapShot unavailable in Wails desktop mode.")),
    setSnapShotAnimationDestination: noopPromiseVoid,
    dismissSnapShotAnimation: noopPromiseVoid,
    acknowledgeSnapShot: noopPromiseVoid,

    // SSH environment IPC hooks
    ensureSshEnvironment: (target, options) =>
      ipcPost("ensureSshEnvironment", { target, ...(options ? { options } : {}) }),
    testSshHost: (target) => ipcPost("testSshHost", { target }),
    openSshTerminal: (target) => ipcPost("openSshTerminal", { target }).then(() => undefined),
    disconnectSshEnvironment: (target) =>
      ipcPost("disconnectSshEnvironment", { target }).then(() => undefined),
    fetchSshEnvironmentDescriptor: (httpBaseUrl) =>
      ipcPost("fetchSshEnvironmentDescriptor", { httpBaseUrl }),
    bootstrapSshBearerSession: (httpBaseUrl, credential) =>
      ipcPost("bootstrapSshBearerSession", { httpBaseUrl, credential }),
    fetchSshSessionState: (httpBaseUrl, bearerToken) =>
      ipcPost("fetchSshSessionState", { httpBaseUrl, bearerToken }),
    onSshPasswordPrompt: (listener) => {
      const unsub = subscribe(listeners.sshPasswordPrompt, listener);
      ensureSshEventSource();
      return () => {
        unsub();
        closeSshEventSourceIfUnused();
      };
    },
    onSshPasswordPromptSettled: (listener) => {
      const unsub = subscribe(listeners.sshPasswordPromptSettled, listener);
      ensureSshEventSource();
      return () => {
        unsub();
        closeSshEventSourceIfUnused();
      };
    },
    resolveSshPasswordPrompt: (requestId, password) =>
      ipcPost("resolveSshPasswordPrompt", { requestId, password }).then(() => undefined),

    getServerExposureState: () => ipcPost("getServerExposureState"),
    setServerExposureMode: (mode) => ipcPost("setServerExposureMode", { mode }),
    setTailscaleServeEnabled: (input) => ipcPost("setTailscaleServeEnabled", input || {}),
    getAdvertisedEndpoints: () => ipcPost("getAdvertisedEndpoints"),

    // WSL stubs (Windows-only Electron legacy)
    getWslState: () => Promise.resolve(unavailableWslState),
    setWslBackendEnabled: () => Promise.resolve(unavailableWslState),
    setWslDistro: () => Promise.resolve(unavailableWslState),
    setWslOnly: () => Promise.resolve(unavailableWslState),

    // Dialogs, theme, shell, media, editors
    pickFolder: (options) => ipcPost("pickFolder", options || {}),
    toLocalBackendPath: (_backendId, targetPath) =>
      Promise.resolve(typeof targetPath === "string" ? targetPath : null),
    pickProjectFavicon: (initialPath) =>
      ipcPost("pickProjectFavicon", { initialPath: initialPath ?? null }),
    pickThemeFiles: () => ipcPost("pickThemeFiles"),
    setTheme: (theme) => ipcPost("setTheme", { theme }).then(() => undefined),
    showContextMenu: async (items, position, source) => {
      try {
        const res = await ipcPost("showContextMenu", { items, position, source });
        if (res && typeof res === "object" && res.fallback) {
          return showDomContextMenu(items, position);
        }
        return res ?? null;
      } catch {
        return showDomContextMenu(items, position);
      }
    },
    receiveProviderAuthCallback: async (authorizationUrl) => {
      const res = await ipcPost("receiveProviderAuthCallback", { authorizationUrl });
      if (!res || typeof res.callbackUrl !== "string" || !res.callbackUrl) {
        throw new Error("Could not receive provider sign-in callback.");
      }
      return res.callbackUrl;
    },
    cancelProviderAuthCallback: (authorizationUrl) =>
      ipcPost("cancelProviderAuthCallback", { authorizationUrl }).then(() => undefined),
    startFileDrag: () => Promise.resolve(false),
    openExternal: (url) => ipcPost("openExternal", { url }).then(Boolean),
    readMedia: async (url) => {
      const res = await ipcPost("readMedia", { url });
      if (!res || typeof res !== "object") {
        return null;
      }
      return {
        status: Number(res.status || 0),
        mimeType: String(res.mimeType || ""),
        data: decodeBase64ToBytes(res.dataBase64 || ""),
      };
    },
    saveMedia: async (input) => {
      const name =
        input && typeof input.name === "string" && input.name.trim() ? input.name.trim() : "media";
      const mimeType = input && typeof input.mimeType === "string" ? input.mimeType.trim() : "";
      const res = await ipcPost("saveMedia", {
        name,
        mimeType,
        dataBase64: encodeBytesToBase64(input && input.data),
      });
      return {
        saved: Boolean(res && res.saved),
        path: res && typeof res.path === "string" ? res.path : null,
      };
    },
    openSystemSettings: (pane) => ipcPost("openSystemSettings", { pane }).then(Boolean),
    checkSystemPermission: (pane) => ipcPost("checkSystemPermission", { pane }).then(Boolean),
    probeRemoteEditors: () => ipcPost("probeRemoteEditors"),
    pasteAsText: async () => {
      await ipcPost("pasteAsText").catch(() => undefined);
      try {
        if (typeof document !== "undefined" && typeof document.execCommand === "function") {
          document.execCommand("paste");
        }
      } catch {}
    },

    // Listeners & window events
    onMenuAction: (listener) => subscribe(listeners.menuAction, listener),
    onSnapShotEvent: (listener) => subscribe(listeners.snapShotEvent, listener),
    onQuitShortcut: (listener) => subscribe(listeners.quitShortcut, listener),
    onWindowFullscreenStateChange: (listener) => subscribe(listeners.windowFullscreen, listener),

    getUpdateState: () => ipcPost("getUpdateState"),
    setUpdateChannel: async (channel, minimumVersion) => {
      const res = await ipcPost("setUpdateChannel", { channel, minimumVersion });
      if (res && typeof res === "object") {
        emit(listeners.updateState, res.state && typeof res.state === "object" ? res.state : res);
      }
      return res;
    },
    checkForUpdate: async () => {
      const res = await ipcPost("checkForUpdate");
      if (res && res.state && typeof res.state === "object") {
        emit(listeners.updateState, res.state);
      }
      return res;
    },
    downloadUpdate: async () => {
      const res = await ipcPost("downloadUpdate");
      if (res && res.state && typeof res.state === "object") {
        emit(listeners.updateState, res.state);
      }
      return res;
    },
    applyPendingOTA: (expectedVersion) => ipcPost("applyPendingOTA", { expectedVersion }),
    installUpdate: async (expectedVersion) => {
      const res = await ipcPost("installUpdate", { expectedVersion });
      if (res && res.state && typeof res.state === "object") {
        emit(listeners.updateState, res.state);
      }
      return res;
    },
    setUpdatePreferences: async (preferences) => {
      const res = await ipcPost("setUpdatePreferences", preferences || {});
      if (res && typeof res === "object") {
        emit(listeners.updateState, res.state && typeof res.state === "object" ? res.state : res);
      }
      return res;
    },
    scheduleInstallWhenIdle: async (scheduled) => {
      const res = await ipcPost("scheduleInstallWhenIdle", { scheduled: Boolean(scheduled) });
      if (res && typeof res === "object") {
        emit(listeners.updateState, res.state && typeof res.state === "object" ? res.state : res);
      }
      return res;
    },
    reportUserActivity: () => ipcPost("reportUserActivity", {}).then(() => undefined),
    getWebBundleVersion: () => webBundleVersion,
    onUpdateState: (listener) => {
      const unsubscribe = subscribe(listeners.updateState, listener);
      if (listeners.updateState.size > 0) {
        ensureUpdateEventSource();
      }
      return () => {
        unsubscribe();
        closeUpdateEventSourceIfUnused();
      };
    },

    // CLI command management
    cliCommand: {
      getState: () => ipcPost("cliCommand.getState"),
      install: () => ipcPost("cliCommand.install"),
      uninstall: () => ipcPost("cliCommand.uninstall"),
      addToPath: () => ipcPost("cliCommand.addToPath"),
    },

    // Web links & app activation
    webLinks: {
      setReady: (ready) =>
        ipcPost("webLinks.setReady", { ready: Boolean(ready) }).then(() => undefined),
      onOpen: (listener) => subscribe(listeners.webLinkOpen, listener),
    },
    appActivation: {
      setReady: (ready) =>
        ipcPost("appActivation.setReady", { ready: Boolean(ready) }).then(() => undefined),
      complete: (response) =>
        ipcPost("appActivation.complete", response || {}).then(() => undefined),
      onRequest: (listener) => subscribe(listeners.appActivationRequest, listener),
    },

    // Safe non-throwing DesktopPreviewBridge stubs (Electron webview guest internals)
    preview: {
      setForwardedShortcuts: noopPromiseVoid,
      createTab: noopPromiseVoid,
      closeTab: noopPromiseVoid,
      registerWebview: noopPromiseVoid,
      navigate: noopPromiseVoid,
      goBack: noopPromiseVoid,
      goForward: noopPromiseVoid,
      refresh: noopPromiseVoid,
      stopLoading: noopPromiseVoid,
      zoomIn: noopPromiseVoid,
      zoomOut: noopPromiseVoid,
      resetZoom: noopPromiseVoid,
      setZoomFactor: noopPromiseVoid,
      hardReload: noopPromiseVoid,
      setColorScheme: noopPromiseVoid,
      setAudioMuted: noopPromiseVoid,
      findInPage: noopPromiseVoid,
      stopFindInPage: noopPromiseVoid,
      setShown: noopPromiseVoid,
      setCaptureDrawn: noopPromiseVoid,
      openDevTools: noopPromiseVoid,
      clearCookies: noopPromiseVoid,
      clearCache: noopPromiseVoid,
      getPreviewConfig: () =>
        Promise.resolve({
          partition: "default",
          webPreferences: "",
          preloadUrl: null,
        }),
      onTunnelAccessRequest: (listener) =>
        subscribe(listeners.previewTunnelAccessRequest, listener),
      resolveTunnelAccess: noopPromiseVoid,
      forwardPort: (_envId, remotePort) =>
        Promise.resolve({
          environmentId: _envId,
          remotePort,
          localPort: remotePort,
        }),
      stopPortForward: noopPromiseVoid,
      listPortForwards: () => Promise.resolve([]),
      sharesLoopback: () => Promise.resolve(true),
      onPortForwards: (listener) => subscribe(listeners.previewPortForwards, listener),
      listBrowserImportSources: () => Promise.resolve([]),
      importBrowserCookies: () =>
        Promise.resolve({
          imported: 0,
          skipped: 0,
          skippedDomains: [],
        }),
      setAnnotationTheme: noopPromiseVoid,
      setAnnotationSendEnabled: noopPromiseVoid,
      annotationVoice: {
        onEvent: (listener) => subscribe(listeners.previewAnnotationVoiceEvent, listener),
        update: noopPromiseVoid,
      },
      pickElement: () => Promise.resolve(null),
      cancelPickElement: noopPromiseVoid,
      captureScreenshot: () =>
        Promise.resolve({
          _tag: "PreviewCaptureFailure",
          reason: "capture-unavailable",
          stage: "screenshot",
        }),
      revealArtifact: noopPromiseVoid,
      copyArtifactToClipboard: noopPromiseVoid,
      pictureInPicture: {
        open: noopPromiseVoid,
        close: noopPromiseVoid,
      },
      recording: {
        onInput: (listener) => subscribe(listeners.previewRecordingInput, listener),
        startScreencast: () =>
          Promise.resolve({
            _tag: "PreviewCaptureFailure",
            reason: "capture-unavailable",
            stage: "recording-start",
          }),
        stopScreencast: noopPromiseVoid,
        save: (tabId, mimeType) =>
          Promise.resolve({
            id: "",
            tabId,
            path: "",
            mimeType: mimeType || "video/webm",
            sizeBytes: 0,
            createdAt: new Date().toISOString(),
          }),
      },
      onStateChange: (listener) => subscribe(listeners.previewStateChange, listener),
      onPointerEvent: (listener) => subscribe(listeners.previewPointerEvent, listener),
      onOpenLink: (listener) => subscribe(listeners.previewOpenLink, listener),
      onFindResult: (listener) => subscribe(listeners.previewFindResult, listener),
    },
  };

  Object.defineProperty(window, "desktopBridge", {
    value: desktopBridge,
    writable: false,
    enumerable: true,
    configurable: true,
  });

  // Wails v3 WKWebView does not implement WKUIDelegate createWebViewWithConfiguration,
  // so window.open(...) and <a target="_blank"> clicks silently do nothing unless bridged
  // to the native OS browser via desktopBridge.openExternal.
  function resolveExternalOpenTarget(rawUrl) {
    if (typeof rawUrl !== "string") return null;
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.toLowerCase() === "about:blank") return null;
    try {
      const base =
        window.location && typeof window.location.href === "string"
          ? window.location.href
          : "http://127.0.0.1/";
      const parsed = new URL(trimmed, base);
      const protocol = parsed.protocol.toLowerCase();
      if (protocol !== "http:" && protocol !== "https:" && protocol !== "mailto:") {
        return null;
      }
      if (
        window.location &&
        parsed.origin === window.location.origin &&
        parsed.pathname === window.location.pathname &&
        parsed.hash
      ) {
        return null;
      }
      return parsed.href;
    } catch {
      return null;
    }
  }

  if (window === window.top) {
    const nativeWindowOpen = typeof window.open === "function" ? window.open.bind(window) : null;
    window.open = function botvisWailsWindowOpen(url, target, features) {
      const rawUrl = typeof url === "string" ? url : url instanceof URL ? url.href : "";
      const externalUrl = resolveExternalOpenTarget(rawUrl);
      if (externalUrl) {
        void desktopBridge.openExternal(externalUrl).catch(() => undefined);
        return null;
      }
      return nativeWindowOpen ? nativeWindowOpen(url, target, features) : null;
    };

    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("click", (event) => {
        if (event.defaultPrevented || event.button !== 0) return;
        const target =
          typeof Element !== "undefined" && event.target instanceof Element ? event.target : null;
        const anchor = target ? target.closest("a[href]") : null;
        if (!anchor || anchor.hasAttribute("download")) return;
        const linkTarget = (anchor.getAttribute("target") || "").trim().toLowerCase();
        if (linkTarget !== "_blank") return;
        const externalUrl = resolveExternalOpenTarget(anchor.getAttribute("href"));
        if (!externalUrl) return;
        event.preventDefault();
        void desktopBridge.openExternal(externalUrl).catch(() => undefined);
      });
    }
  }

  // Automatically authenticate UI requests from packages/botvis-web (fetch + EventSource)
  // targeting the local Botvis control-plane endpoints without modifying upstream web sources.
  const botvisOrigins = new Set();
  if (Array.isArray(init.localEnvironmentBootstraps)) {
    for (const entry of init.localEnvironmentBootstraps) {
      if (entry && typeof entry.httpBaseUrl === "string" && entry.httpBaseUrl) {
        try {
          botvisOrigins.add(new URL(entry.httpBaseUrl, window.location.href).origin);
        } catch {}
      }
    }
  }
  if (
    window.location &&
    typeof window.location.origin === "string" &&
    /^(https?|wails):\/\//i.test(window.location.origin)
  ) {
    botvisOrigins.add(window.location.origin);
  }

  function primaryBootstrapToken() {
    if (!Array.isArray(init.localEnvironmentBootstraps)) return "";
    const primary =
      init.localEnvironmentBootstraps.find((entry) => entry && entry.id === "primary") ||
      init.localEnvironmentBootstraps[0];
    return primary && typeof primary.bootstrapToken === "string" ? primary.bootstrapToken : "";
  }

  function isProtectedBotvisApiUrl(rawUrl) {
    if (!rawUrl || botvisOrigins.size === 0) return false;
    try {
      const base =
        window.location && typeof window.location.href === "string"
          ? window.location.href
          : "http://127.0.0.1";
      const parsed = new URL(String(rawUrl), base);
      if (!botvisOrigins.has(parsed.origin)) return false;
      const pathname = parsed.pathname.replace(/^\/+/, "/");
      return (
        pathname.startsWith("/api/extensions/botvis.core/") || pathname.startsWith("/api/botvis/")
      );
    } catch {
      return false;
    }
  }

  let cachedBotvisBearerToken = "";
  let pendingBotvisBearerPromise = null;
  function resolveBotvisAuthToken() {
    if (cachedBotvisBearerToken) {
      return Promise.resolve(cachedBotvisBearerToken);
    }
    if (!pendingBotvisBearerPromise) {
      pendingBotvisBearerPromise = desktopBridge
        .getLocalEnvironmentBearerToken()
        .then((tok) => {
          if (typeof tok === "string" && tok.trim()) {
            cachedBotvisBearerToken = tok.trim();
            return cachedBotvisBearerToken;
          }
          return primaryBootstrapToken();
        })
        .catch(() => primaryBootstrapToken())
        .finally(() => {
          pendingBotvisBearerPromise = null;
        });
    }
    return pendingBotvisBearerPromise;
  }

  function hasExplicitAuthHeader(headers) {
    return (
      headers.has("authorization") ||
      headers.has("x-botvis-bootstrap-token") ||
      headers.has("x-desktop-bootstrap-token") ||
      headers.has("x-botvis-local-secret")
    );
  }

  if (typeof window.fetch === "function") {
    const origFetch = window.fetch.bind(window);
    window.fetch = async function botvisAuthenticatedFetch(input, reqInit) {
      const rawUrl =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input && typeof input.url === "string"
              ? input.url
              : "";
      if (!isProtectedBotvisApiUrl(rawUrl)) {
        return origFetch(input, reqInit);
      }

      const mergedHeaders = new Headers(
        typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined,
      );
      if (reqInit && reqInit.headers) {
        new Headers(reqInit.headers).forEach((val, key) => {
          mergedHeaders.set(key, val);
        });
      }
      if (hasExplicitAuthHeader(mergedHeaders)) {
        return origFetch(input, reqInit);
      }

      const token = await resolveBotvisAuthToken();
      if (!token) {
        return origFetch(input, reqInit);
      }
      mergedHeaders.set("Authorization", `Bearer ${token}`);
      if (typeof Request !== "undefined" && input instanceof Request) {
        const nextInit = reqInit
          ? { ...reqInit, headers: mergedHeaders }
          : { headers: mergedHeaders };
        return origFetch(new Request(input, nextInit));
      }
      return origFetch(input, { ...reqInit, headers: mergedHeaders });
    };
  }

  if (typeof window.EventSource === "function") {
    const OrigEventSource = window.EventSource;
    const rewriteBotvisSseUrl = (rawUrl) => {
      if (!isProtectedBotvisApiUrl(rawUrl)) {
        return rawUrl;
      }
      try {
        const base =
          window.location && typeof window.location.href === "string"
            ? window.location.href
            : "http://127.0.0.1";
        const parsed = new URL(String(rawUrl), base);
        if (parsed.searchParams.has("token") || parsed.searchParams.has("access_token")) {
          return rawUrl;
        }
        const tok = primaryBootstrapToken() || cachedBotvisBearerToken;
        if (tok) {
          parsed.searchParams.set("token", tok);
          return parsed.toString();
        }
      } catch {}
      return rawUrl;
    };

    class BotvisEventSource extends OrigEventSource {
      constructor(url, eventSourceInitDict) {
        super(rewriteBotvisSseUrl(url), eventSourceInitDict);
      }
    }
    window.EventSource = BotvisEventSource;
  }

  // Handle titlebar double-click to toggle maximize/restore via the desktop IPC bridge.
  // Wails v3.1.0's built-in handler ignores macOS Sequoia/Tahoe's default
  // AppleActionOnDoubleClick="Fill" preference and skips Windows/Linux.
  if (typeof window.addEventListener === "function" && window === window.top) {
    window.addEventListener(
      "dblclick",
      (event) => {
        if (!event || event.button !== 0) return;
        const rawTarget = event.target;
        const target =
          typeof HTMLElement !== "undefined" && rawTarget instanceof HTMLElement
            ? rawTarget
            : rawTarget && rawTarget.parentElement
              ? rawTarget.parentElement
              : null;
        if (!target || typeof window.getComputedStyle !== "function") return;
        const style = window.getComputedStyle(target);
        if (style.getPropertyValue("--wails-draggable").trim() !== "drag") return;
        if (
          typeof event.offsetX === "number" &&
          typeof event.offsetY === "number" &&
          (event.offsetX < 0 ||
            event.offsetX >= target.clientWidth ||
            event.offsetY < 0 ||
            event.offsetY >= target.clientHeight)
        ) {
          return;
        }
        event.stopImmediatePropagation();
        event.stopPropagation();
        event.preventDefault();
        void ipcPost("toggleWindowMaximise").catch(() => undefined);
      },
      { capture: true },
    );
  }

  // Native OS file-drop bridge for Wails v3: native drag overlays intercept external drags on
  // macOS/Linux, so we synthesize DOM drag/drop events with File objects (and .path for folders).
  const MAX_NATIVE_DROPPED_FILE_BYTES = 64 * 1024 * 1024;
  let nativeDragActive = false;
  let activeNativeDropTarget = null;
  let lastDroppedHoverTarget = null;
  let lastNativeDomFileDropAt = 0;

  async function ipcPostBinary(action, payload) {
    const headers = {
      "Content-Type": "application/json",
    };
    if (bridgeNonce) {
      headers["X-Botvis-Bridge-Nonce"] = bridgeNonce;
    }
    const response = await fetch(`/__botvis_desktop_ipc/${encodeURIComponent(action)}`, {
      method: "POST",
      headers,
      credentials: "same-origin",
      body: payload === undefined ? "{}" : JSON.stringify(payload),
    });
    if (!response.ok) {
      throw new Error(`Desktop IPC ${action} failed with HTTP ${response.status}`);
    }
    return response.arrayBuffer();
  }

  function makeHoverDataTransfer() {
    return {
      types: ["Files"],
      files: [],
      items: [],
      dropEffect: "copy",
      effectAllowed: "copy",
    };
  }

  function createSyntheticDragEvent(type, options) {
    const ev = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "dataTransfer", {
      value: options.dataTransfer,
      configurable: true,
    });
    if (typeof options.clientX === "number") {
      Object.defineProperty(ev, "clientX", { value: options.clientX, configurable: true });
    }
    if (typeof options.clientY === "number") {
      Object.defineProperty(ev, "clientY", { value: options.clientY, configurable: true });
    }
    if ("relatedTarget" in options) {
      Object.defineProperty(ev, "relatedTarget", {
        value: options.relatedTarget ?? null,
        configurable: true,
      });
    }
    Object.defineProperty(ev, "__botvisSyntheticDrop", {
      value: true,
      configurable: true,
    });
    return ev;
  }

  function findFileDropTarget(x, y) {
    if (typeof document === "undefined" || typeof document.elementFromPoint !== "function") {
      return null;
    }
    const hit = document.elementFromPoint(x, y);
    if (!hit || typeof hit.closest !== "function") {
      return null;
    }
    return hit.closest("[data-file-drop-target]");
  }

  function clearNativeDragHover() {
    const prev = activeNativeDropTarget;
    activeNativeDropTarget = null;
    if (prev && prev.isConnected) {
      prev.dispatchEvent(
        createSyntheticDragEvent("dragleave", {
          relatedTarget: null,
          dataTransfer: makeHoverDataTransfer(),
        }),
      );
    }
  }

  function syncNativeDragHover(x, y) {
    const next = findFileDropTarget(x, y);
    const prev = activeNativeDropTarget;
    if (prev !== next) {
      if (prev && prev.isConnected) {
        prev.dispatchEvent(
          createSyntheticDragEvent("dragleave", {
            clientX: x,
            clientY: y,
            relatedTarget: next,
            dataTransfer: makeHoverDataTransfer(),
          }),
        );
      }
      if (next) {
        next.dispatchEvent(
          createSyntheticDragEvent("dragenter", {
            clientX: x,
            clientY: y,
            relatedTarget: prev,
            dataTransfer: makeHoverDataTransfer(),
          }),
        );
      }
      activeNativeDropTarget = next;
    }
    if (next) {
      next.dispatchEvent(
        createSyntheticDragEvent("dragover", {
          clientX: x,
          clientY: y,
          dataTransfer: makeHoverDataTransfer(),
        }),
      );
    }
  }

  function installWailsDragHoverWrappers() {
    if (typeof window === "undefined" || window !== window.top) return;
    window._wails = window._wails || {};
    const wrapMethod = (prop, makeWrapper) => {
      let original = typeof window._wails[prop] === "function" ? window._wails[prop] : null;
      let wrapped = original ? makeWrapper(original) : undefined;
      try {
        Object.defineProperty(window._wails, prop, {
          configurable: true,
          enumerable: true,
          get() {
            return wrapped;
          },
          set(fn) {
            original = typeof fn === "function" ? fn : null;
            wrapped = original ? makeWrapper(original) : fn;
          },
        });
      } catch {}
    };

    wrapMethod(
      "handleDragEnter",
      (orig) =>
        function (...args) {
          if (window._wails?.flags?.enableFileDrop !== false) {
            nativeDragActive = true;
            lastDroppedHoverTarget = null;
          }
          return orig.apply(this, args);
        },
    );
    wrapMethod(
      "handleDragOver",
      (orig) =>
        function (x, y, ...rest) {
          const result = orig.apply(this, [x, y, ...rest]);
          if (nativeDragActive && window._wails?.flags?.enableFileDrop !== false) {
            syncNativeDragHover(x, y);
          }
          return result;
        },
    );
    wrapMethod(
      "handleDragLeave",
      (orig) =>
        function (...args) {
          nativeDragActive = false;
          lastDroppedHoverTarget = null;
          const result = orig.apply(this, args);
          clearNativeDragHover();
          return result;
        },
    );
    // Wails's native macOS/Linux drag throttle schedules a trailing 50ms handleDragOver timer
    // that can fire after performDragOperation. Mark the drag inactive and clear hover immediately
    // on drop so trailing dragover updates never re-show the drop overlay.
    wrapMethod(
      "handlePlatformFileDrop",
      (orig) =>
        function (...args) {
          nativeDragActive = false;
          lastDroppedHoverTarget = activeNativeDropTarget;
          clearNativeDragHover();
          return orig.apply(this, args);
        },
    );
  }
  installWailsDragHoverWrappers();

  // On Windows WebView2, native DOM drop events fire directly for files (so we record a
  // short window to avoid duplicating them when Wails also fires WindowFilesDropped). For
  // folders, WebView2 File objects lack .path, so we route folder drops through Wails's
  // postMessageWithAdditionalObjects -> WindowFilesDropped -> handleNativeFileDrop.
  if (
    typeof window !== "undefined" &&
    typeof window.addEventListener === "function" &&
    window === window.top &&
    clientPlatform === "win32"
  ) {
    window.addEventListener(
      "drop",
      (event) => {
        if (!event || event.__botvisSyntheticDrop) return;
        const dt = event.dataTransfer;
        if (!dt || !dt.types || !Array.from(dt.types).includes("Files")) return;

        let hasDirectory = false;
        const droppedFiles = [];
        if (dt.items) {
          for (const item of Array.from(dt.items)) {
            if (item.kind !== "file") continue;
            if (
              typeof item.webkitGetAsEntry === "function" &&
              item.webkitGetAsEntry()?.isDirectory
            ) {
              hasDirectory = true;
            }
            const f = item.getAsFile();
            if (f) droppedFiles.push(f);
          }
        }
        if (
          hasDirectory &&
          droppedFiles.length > 0 &&
          window.chrome?.webview?.postMessageWithAdditionalObjects &&
          window._wails?.flags?.enableFileDrop !== false
        ) {
          event.preventDefault();
          event.stopImmediatePropagation();
          const dropTarget =
            typeof Element !== "undefined" && event.target instanceof Element
              ? event.target.closest("[data-file-drop-target]")
              : null;
          if (dropTarget) {
            dropTarget.dispatchEvent(
              createSyntheticDragEvent("dragleave", {
                relatedTarget: null,
                dataTransfer: makeHoverDataTransfer(),
              }),
            );
          }
          const x = typeof event.clientX === "number" ? Math.round(event.clientX) : 0;
          const y = typeof event.clientY === "number" ? Math.round(event.clientY) : 0;
          window.chrome.webview.postMessageWithAdditionalObjects(
            `file:drop:${x}:${y}`,
            droppedFiles,
          );
          return;
        }
        lastNativeDomFileDropAt = Date.now();
      },
      { capture: true },
    );
  }

  async function handleNativeFileDrop(payload) {
    nativeDragActive = false;
    const hoveredTarget = activeNativeDropTarget || lastDroppedHoverTarget;
    lastDroppedHoverTarget = null;
    clearNativeDragHover();
    if (Date.now() - lastNativeDomFileDropAt < 1500) {
      return;
    }
    if (
      !payload ||
      typeof payload.dropId !== "string" ||
      !payload.dropId ||
      !Array.isArray(payload.entries) ||
      payload.entries.length === 0
    ) {
      return;
    }

    const x = typeof payload.x === "number" ? payload.x : 0;
    const y = typeof payload.y === "number" ? payload.y : 0;
    let dropTarget = findFileDropTarget(x, y);
    if (!dropTarget && hoveredTarget && hoveredTarget.isConnected) {
      dropTarget = hoveredTarget;
    }
    if (!dropTarget && x === 0 && y === 0 && typeof document !== "undefined") {
      dropTarget = document.querySelector('[data-chat-workspace-drop-target="true"]');
    }
    if (!dropTarget) {
      return;
    }

    const files = [];
    const items = [];
    for (const entry of payload.entries) {
      if (!entry || typeof entry.name !== "string" || typeof entry.path !== "string") continue;
      let file = null;
      if (entry.isDirectory) {
        file = new File([], entry.name, { type: "" });
      } else if (typeof entry.size === "number" && entry.size > MAX_NATIVE_DROPPED_FILE_BYTES) {
        file = new File([], entry.name, { type: entry.mimeType || "" });
        try {
          Object.defineProperty(file, "size", { value: entry.size, configurable: true });
        } catch {}
      } else {
        try {
          const bytes = await ipcPostBinary("readDroppedFile", {
            dropId: payload.dropId,
            index: entry.index,
          });
          file = new File([bytes], entry.name, { type: entry.mimeType || "" });
        } catch (err) {
          console.error("[botvis-wails-bridge] failed to read dropped file:", entry.path, err);
          continue;
        }
      }
      try {
        Object.defineProperty(file, "path", {
          value: entry.path,
          enumerable: true,
          configurable: true,
        });
      } catch {}
      const capturedFile = file;
      const isDirectory = Boolean(entry.isDirectory);
      files.push(capturedFile);
      items.push({
        kind: "file",
        type: capturedFile.type,
        getAsFile: () => capturedFile,
        webkitGetAsEntry: () => ({
          isDirectory,
          isFile: !isDirectory,
          name: capturedFile.name,
          fullPath: `/${capturedFile.name}`,
        }),
      });
    }

    if (files.length === 0) {
      dropTarget.dispatchEvent(
        createSyntheticDragEvent("dragleave", {
          relatedTarget: null,
          dataTransfer: makeHoverDataTransfer(),
        }),
      );
      return;
    }

    const dataTransfer = {
      types: ["Files"],
      files,
      items,
      dropEffect: "copy",
      effectAllowed: "copy",
    };
    dropTarget.dispatchEvent(
      createSyntheticDragEvent("drop", {
        clientX: x,
        clientY: y,
        dataTransfer,
      }),
    );
  }

  // Internal runtime hooks used by Wails native Go menus and window events.
  window.__BOTVIS_WAILS__ = {
    handleNativeFileDrop: (payload) => {
      void handleNativeFileDrop(payload);
    },
    emitMenuAction: (action) => {
      if (typeof action === "string" && action) {
        emit(listeners.menuAction, action);
      }
    },
    emitNotificationClick: (id) => {
      if (typeof id === "string" && id) {
        emit(listeners.notificationClick, id);
      }
    },
    openTrayUnreadItem: (item) => {
      if (item && typeof item === "object") {
        emit(listeners.trayUnreadItemClick, item);
      }
    },
    navigate: (routePath) => {
      if (typeof routePath !== "string" || !routePath) return;
      const normalized = routePath.startsWith("/") ? routePath : `/${routePath}`;
      if (window.location.hash !== `#${normalized}`) {
        window.location.hash = `#${normalized}`;
      } else {
        window.dispatchEvent(new Event("hashchange"));
      }
    },
    setFullscreenState: (next) => {
      const flag = Boolean(next);
      if (flag !== fullscreenState) {
        fullscreenState = flag;
        emit(listeners.windowFullscreen, flag);
      }
    },
    setZoomFactor: (next) => {
      if (typeof next === "number" && next > 0) {
        zoomFactor = next;
      }
    },
    emitWebLink: (url) => {
      if (typeof url === "string" && url) {
        emit(listeners.webLinkOpen, url);
      }
    },
    emitUpdateState: (state) => {
      if (state && typeof state === "object") {
        emit(listeners.updateState, state);
      }
    },
  };
})();
