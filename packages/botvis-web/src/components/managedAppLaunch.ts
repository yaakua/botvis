import { readLocalApi } from "~/localApi";
import { resolveDesktopBootstrapMediaToken } from "../context/BotvisContext.tsx";

const SCOPED_APP_MOUNT_RE = /\/_botvis_app\/[a-f0-9]{48}\/api\/extensions\/botvis\.core\/apps\//;
const LOOPBACK_ORIGIN_RE = /^http:\/\/(127\.0\.0\.1|localhost):\d+$/;

export interface ManagedAppLaunchOptions {
  readonly fetchImpl?: typeof fetch | undefined;
}

export async function checkManagedAppEntry(src: string, signal: AbortSignal) {
  const isScoped = SCOPED_APP_MOUNT_RE.test(src);
  const response = await fetch(src, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    cache: "no-store",
    credentials: isScoped ? "omit" : "same-origin",
  }).catch(() => null);
  if (!response) return "unavailable";
  void response.body?.cancel().catch(() => {});
  if (response.status === 401 || response.status === 403) return "unauthorized";
  return response.ok ? "ready" : "unavailable";
}

export async function managedAppUrl(
  base: string,
  path: string,
  options?: ManagedAppLaunchOptions,
): Promise<string> {
  const proxyPath = path.replace(/\/+$/, "");
  const origin = base.replace(/\/+$/, "");
  const url = origin + proxyPath + "/";
  const slug = /^\/api\/extensions\/botvis\.core\/apps\/([a-z0-9][a-z0-9_-]{0,127})$/.exec(
    proxyPath,
  )?.[1];
  if (!slug || !LOOPBACK_ORIGIN_RE.test(origin)) return url;
  const bootstrap = resolveDesktopBootstrapMediaToken(origin);
  if (!bootstrap) {
    if (
      typeof window !== "undefined" &&
      window.desktopBridge
        ?.getLocalEnvironmentBootstraps?.()
        .some((entry) => entry.httpBaseUrl?.replace(/\/+$/, "") === origin)
    ) {
      throw new DOMException("Missing desktop app authorization", "NotAllowedError");
    }
    if (!options?.fetchImpl) return url;
    const response = await options.fetchImpl(
      `${origin}/api/extensions/botvis.core/desktop-app-launch/${slug}`,
      {
        method: "POST",
        redirect: "error",
        credentials: "include",
      },
    );
    if (response.status === 404 || response.status === 405) return url;
    if (response.status === 401 || response.status === 403) {
      throw new DOMException("HTTP " + response.status, "NotAllowedError");
    }
    if (!response.ok) throw new Error("HTTP " + response.status);
    const key = (await response.text()).trim();
    if (!/^[a-f0-9]{48}$/.test(key)) throw new Error("Invalid app launch response");
    return `${origin}/_botvis_app/${key}${proxyPath}/`;
  }
  const response = await fetch(`${origin}/api/extensions/botvis.core/desktop-app-launch/${slug}`, {
    method: "POST",
    headers: { "X-Botvis-Bootstrap-Token": bootstrap },
    redirect: "error",
    credentials: "omit",
  });
  if (response.status === 401 || response.status === 403)
    throw new DOMException("HTTP " + response.status, "NotAllowedError");
  if (!response.ok) throw new Error("HTTP " + response.status);
  const key = (await response.text()).trim();
  if (!/^[a-f0-9]{48}$/.test(key)) throw new Error("Invalid app launch response");
  return `${origin}/_botvis_app/${key}${proxyPath}/`;
}

export async function openManagedApp(
  base: string,
  proxyPath: string,
  options?: ManagedAppLaunchOptions,
) {
  const effectiveBase =
    base.trim() ||
    (typeof window !== "undefined" && LOOPBACK_ORIGIN_RE.test(window.location.origin)
      ? window.location.origin
      : "");
  const target = new URL(
    await managedAppUrl(effectiveBase, proxyPath, options),
    window.location.origin,
  ).href;
  const shell = readLocalApi()?.shell;
  if (shell?.openExternal) {
    try {
      await shell.openExternal(target);
      return;
    } catch {
      /* Fall back to browser navigation. */
    }
  }
  window.open(target, "_blank", "noopener,noreferrer");
}
