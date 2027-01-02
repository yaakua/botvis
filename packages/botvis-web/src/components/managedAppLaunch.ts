import { readLocalApi } from "~/localApi";
import { resolveDesktopBootstrapMediaToken } from "../context/BotvisContext.tsx";

export async function checkManagedAppEntry(src: string, signal: AbortSignal) {
  const response = await fetch(src, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    cache: "no-store",
  }).catch(() => null);
  if (!response) return "unavailable";
  void response.body?.cancel().catch(() => {});
  if (response.status === 401 || response.status === 403) return "unauthorized";
  return response.ok ? "ready" : "unavailable";
}

export async function managedAppUrl(base: string, path: string): Promise<string> {
  const proxyPath = path.replace(/\/+$/, "");
  const origin = base.replace(/\/+$/, "");
  const url = origin + proxyPath + "/";
  const slug = /^\/api\/extensions\/botvis\.core\/apps\/([a-z0-9][a-z0-9_-]{0,127})$/.exec(
    proxyPath,
  )?.[1];
  if (!slug || !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) return url;
  const bootstrap = resolveDesktopBootstrapMediaToken(origin);
  if (!bootstrap) {
    if (
      typeof window !== "undefined" &&
      window.desktopBridge
        ?.getLocalEnvironmentBootstraps?.()
        .some((entry) => entry.httpBaseUrl?.replace(/\/+$/, "") === origin)
    )
      throw new DOMException("Missing desktop app authorization", "NotAllowedError");
    return url;
  }
  const response = await fetch(origin + "/api/extensions/botvis.core/desktop-app-launch/" + slug, {
    method: "POST",
    headers: { "X-Botvis-Bootstrap-Token": bootstrap },
    redirect: "error",
    credentials: "omit",
  });
  if (response.status === 401 || response.status === 403)
    throw new DOMException("HTTP " + response.status, "NotAllowedError");
  if (!response.ok) throw new Error("HTTP " + response.status);
  const key = await response.text();
  if (!/^[a-f0-9]{48}$/.test(key)) throw new Error("Invalid app launch response");
  return origin + "/_botvis_app/" + key + proxyPath + "/";
}

export async function openManagedApp(base: string, proxyPath: string) {
  const target = new URL(await managedAppUrl(base, proxyPath), window.location.origin).href;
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
