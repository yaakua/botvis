import { readLocalApi } from "~/localApi";
import { resolveDesktopBootstrapMediaToken } from "../context/BotvisContext.tsx";

export async function managedAppUrl(base: string, proxyPath: string): Promise<string> {
  const origin = base.replace(/\/+$/, "");
  const url = origin + proxyPath + "/";
  const slug = /^\/api\/extensions\/botvis\.core\/apps\/([a-z0-9][a-z0-9_-]{0,127})$/.exec(
    proxyPath,
  )?.[1];
  if (!slug || !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) return url;
  const bootstrap = resolveDesktopBootstrapMediaToken(origin);
  if (!bootstrap) return url;
  const response = await fetch(origin + "/api/extensions/botvis.core/desktop-app-launch/" + slug, {
    method: "POST",
    headers: { "X-Botvis-Bootstrap-Token": bootstrap },
    redirect: "error",
    credentials: "omit",
  });
  if (response.status === 404 || response.status === 405) return url;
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
