import type { DesktopNotificationPermission, EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { ClientSettings } from "@t3tools/contracts/settings";
import { msg } from "gt-react";

import completionUrl from "./assets/notification-completion.mp3";
import inputUrl from "./assets/notification-input.mp3";

type NotificationMode = ClientSettings["notificationMode"];
export const NOTIFICATION_MODE_LABELS = {
  off: msg("Off", { $context: "notification setting, no notifications or sound" }),
  notifications: msg("Notifications only"),
  sound: msg("Sound only"),
  "notifications-and-sound": msg("Notifications with sound"),
} satisfies Record<NotificationMode, string>;

export function hasNotificationSound(mode: NotificationMode) {
  return mode === "sound" || mode === "notifications-and-sound";
}

export function hasDesktopNotifications(mode: NotificationMode) {
  return mode === "notifications" || mode === "notifications-and-sound";
}

export interface DesktopNotificationHandle {
  readonly close: () => void;
}

export interface DesktopNotificationPresentationOptions {
  readonly tag: string;
  readonly title: string;
  readonly body?: string;
  readonly subtitle?: string;
  readonly silent?: boolean;
  readonly requireInteraction?: boolean;
  readonly onClick?: () => void;
}

export async function requestDesktopNotificationPermission(): Promise<DesktopNotificationPermission> {
  const bridge = window.desktopBridge;
  if (bridge?.requestNotificationPermission) {
    try {
      const permission = await bridge.requestNotificationPermission();
      if (permission !== "unsupported") {
        return permission;
      }
    } catch {
      // Fall through to Web Notification API when native bridge request fails.
    }
  }
  if (typeof Notification === "undefined" || !window.isSecureContext) {
    return "unsupported";
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return "unsupported";
  }
}

function showWebNotification(
  options: DesktopNotificationPresentationOptions,
): DesktopNotificationHandle | null {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") {
    return null;
  }
  try {
    const notification = new Notification(options.title, {
      tag: options.tag,
      ...(options.body !== undefined ? { body: options.body } : {}),
      ...(options.silent !== undefined ? { silent: options.silent } : {}),
      ...(options.requireInteraction !== undefined
        ? { requireInteraction: options.requireInteraction }
        : {}),
    });
    if (options.onClick) {
      const onClick = options.onClick;
      notification.addEventListener("click", () => {
        notification.close();
        window.focus();
        void window.desktopBridge?.revealWindow().catch(() => undefined);
        onClick();
      });
    }
    return {
      close: () => notification.close(),
    };
  } catch {
    // Some browsers expose Notification but reject desktop presentation.
    return null;
  }
}

/**
 * Presents a desktop notification via the native desktop bridge when available,
 * falling back to the Web Notification API in browsers or unbundled dev runs.
 */
export function showDesktopNotification(
  options: DesktopNotificationPresentationOptions,
): DesktopNotificationHandle | null {
  const bridge = window.desktopBridge;
  if (bridge?.showNotification) {
    let closed = false;
    let fallbackHandle: DesktopNotificationHandle | null = null;
    const unsubscribeClick = bridge.onNotificationClick?.((clickedId) => {
      if (closed || clickedId !== options.tag) return;
      closed = true;
      unsubscribeClick?.();
      void bridge.closeNotification?.(options.tag).catch(() => undefined);
      window.focus();
      void bridge.revealWindow().catch(() => undefined);
      options.onClick?.();
    });

    void bridge
      .showNotification({
        id: options.tag,
        title: options.title,
        ...(options.body !== undefined ? { body: options.body } : {}),
        ...(options.subtitle !== undefined ? { subtitle: options.subtitle } : {}),
        silent: options.silent ?? true,
      })
      .then((shown) => {
        if (closed || shown) return;
        unsubscribeClick?.();
        fallbackHandle = showWebNotification(options);
      })
      .catch(() => {
        if (closed) return;
        unsubscribeClick?.();
        fallbackHandle = showWebNotification(options);
      });

    return {
      close: () => {
        if (closed) return;
        closed = true;
        unsubscribeClick?.();
        fallbackHandle?.close();
        fallbackHandle = null;
        void bridge.closeNotification?.(options.tag).catch(() => undefined);
      },
    };
  }

  return showWebNotification(options);
}

const TAG_HASH_OFFSET_BASIS = 0xcbf29ce484222325n;
const TAG_HASH_PRIME = 0x100000001b3n;
const TAG_HASH_MASK = 0xffffffffffffffffn;

/** Windows drops toast notifications with the 73-character environment/thread tag. */
export function threadNotificationTag(environmentId: EnvironmentId, threadId: ThreadId): string {
  const key = `${environmentId}:${threadId}`;
  let hash = TAG_HASH_OFFSET_BASIS;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= BigInt(key.charCodeAt(index));
    hash = (hash * TAG_HASH_PRIME) & TAG_HASH_MASK;
  }
  return hash.toString(16).padStart(16, "0");
}

let originalFavicon: HTMLLinkElement | undefined;
let badgeFavicon: HTMLLinkElement | undefined;

export function setNotificationBadge(count: number) {
  const bridge = window.desktopBridge;
  let image: string | null = null;
  if (count > 0 && (!bridge || bridge.getClientPlatform() === "win32")) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const context = canvas.getContext("2d");
    if (context) {
      context.fillStyle = "#e5484d";
      context.beginPath();
      context.arc(32, 32, 28, 0, Math.PI * 2);
      context.fill();
      context.fillStyle = "white";
      context.font = `600 ${count > 9 ? 30 : 40}px "Segoe UI", sans-serif`;
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(count > 9 ? "9+" : String(count), 32, 34);
      image = canvas.toDataURL("image/png");
    }
  }
  if (!bridge) {
    if (image) {
      if (!badgeFavicon) {
        originalFavicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]') ?? undefined;
        badgeFavicon = document.createElement("link");
        badgeFavicon.rel = "icon";
        badgeFavicon.type = "image/png";
        badgeFavicon.sizes.value = "64x64";
        originalFavicon?.remove();
        document.head.append(badgeFavicon);
      }
      badgeFavicon.href = image;
    } else if (badgeFavicon) {
      badgeFavicon.remove();
      badgeFavicon = undefined;
      if (originalFavicon) document.head.append(originalFavicon);
      originalFavicon = undefined;
    }
  }
  void bridge?.setNotificationBadge({ count, image }).catch(() => undefined);
}

let audioContext: AudioContext | undefined;
const buffers = new Map<string, Promise<AudioBuffer>>();
/** When each sound's current playback ends, on the audio context's clock. */
const playingUntil = new Map<string, number>();

function loadNotificationBuffer(context: AudioContext, url: string): Promise<AudioBuffer> {
  let buffer = buffers.get(url);
  if (!buffer) {
    buffer = fetch(url)
      .then((response) => response.arrayBuffer())
      .then((data) => context.decodeAudioData(data))
      .catch((error: unknown) => {
        buffers.delete(url);
        throw error;
      });
    buffers.set(url, buffer);
  }
  return buffer;
}

/** Called from a gesture so browsers allow later background playback. */
export function unlockNotificationAudio() {
  const firstUnlock = audioContext === undefined;
  audioContext ??= new AudioContext();
  void audioContext.resume().catch(() => undefined);
  if (!firstUnlock) return;
  // Fetch and decode during interaction so the first alert is ready when the thread finishes.
  for (const url of [completionUrl, inputUrl]) {
    void loadNotificationBuffer(audioContext, url).catch(() => undefined);
  }
}

export async function playNotificationSound(
  kind: "completion" | "input",
  shouldPlay: () => boolean,
) {
  if (!audioContext || audioContext.state !== "running") return;
  const context = audioContext;
  const url = kind === "completion" ? completionUrl : inputUrl;
  try {
    const decoded = await loadNotificationBuffer(context, url);
    if (!shouldPlay() || context.state !== "running") return;
    // Coalesce same-sound bursts after decode to avoid clipping; input and completion alerts keep separate slots.
    if (context.currentTime < (playingUntil.get(url) ?? 0)) return;
    const source = context.createBufferSource();
    source.buffer = decoded;
    source.connect(context.destination);
    source.start();
    playingUntil.set(url, context.currentTime + decoded.duration);
  } catch {
    // A failed load is retried on the next alert.
  }
}
