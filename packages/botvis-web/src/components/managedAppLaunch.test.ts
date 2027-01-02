import { afterEach, expect, it, vi } from "vite-plus/test";
import { managedAppUrl, openManagedApp } from "./managedAppLaunch.ts";
const openExternal = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("~/localApi", () => ({ readLocalApi: () => ({ shell: { openExternal } }) }));
vi.mock("../context/BotvisContext.tsx", () => ({
  resolveDesktopBootstrapMediaToken: () => "test-only",
}));
const base = "http://127.0.0.1:3773";
const path = "/api/extensions/botvis.core/apps/pinhuo-desk";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
it("uses separate scoped URLs for the frame and external browser without passing desktop credentials to either", async () => {
  vi.stubGlobal("window", { location: { origin: base } });
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response("a".repeat(48)))
    .mockResolvedValueOnce(new Response("b".repeat(48)));
  vi.stubGlobal("fetch", request);
  expect(await managedAppUrl(base, path)).toBe(
    base + "/_botvis_app/" + "a".repeat(48) + path + "/",
  );
  await openManagedApp(base, path);
  expect(openExternal).toHaveBeenCalledWith(base + "/_botvis_app/" + "b".repeat(48) + path + "/");
  expect(request).toHaveBeenCalledWith(
    base + "/api/extensions/botvis.core/desktop-app-launch/pinhuo-desk",
    expect.objectContaining({ method: "POST", redirect: "error" }),
  );
});
it("leaves remote environments untouched and rejects failed local launches", async () => {
  const request = vi.fn().mockResolvedValue(new Response("", { status: 401 }));
  vi.stubGlobal("fetch", request);
  expect(await managedAppUrl("https://example.org", path)).toBe("https://example.org" + path + "/");
  expect(request).not.toHaveBeenCalled();
  await expect(managedAppUrl(base, path)).rejects.toThrow("401");
});
