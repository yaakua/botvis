import { afterEach, expect, it, vi } from "vite-plus/test";
import { checkManagedAppEntry, managedAppUrl, openManagedApp } from "./managedAppLaunch.ts";
const { openExternal, resolveBootstrap } = vi.hoisted(() => ({
  openExternal: vi.fn(async () => {}),
  resolveBootstrap: vi.fn<() => string | null>(() => "test-only"),
}));
vi.mock("~/localApi", () => ({ readLocalApi: () => ({ shell: { openExternal } }) }));
vi.mock("../context/BotvisContext.tsx", () => ({
  resolveDesktopBootstrapMediaToken: resolveBootstrap,
}));
const base = "http://127.0.0.1:3773";
const path = "/api/extensions/botvis.core/apps/pinhuo-desk";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  resolveBootstrap.mockReturnValue("test-only");
});
it("uses separate scoped URLs for the frame and external browser without passing desktop credentials to either", async () => {
  vi.stubGlobal("window", { location: { origin: base } });
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response("a".repeat(48)))
    .mockResolvedValueOnce(new Response("b".repeat(48)));
  vi.stubGlobal("fetch", request);
  expect(await managedAppUrl(base, path + "/")).toBe(
    base + "/_botvis_app/" + "a".repeat(48) + path + "/",
  );
  await openManagedApp(base, path);
  expect(openExternal).toHaveBeenCalledWith(base + "/_botvis_app/" + "b".repeat(48) + path + "/");
  expect(request).toHaveBeenCalledWith(
    base + "/api/extensions/botvis.core/desktop-app-launch/pinhuo-desk",
    expect.objectContaining({ method: "POST", redirect: "error" }),
  );
});
it("mints a scoped URL via authenticated fetch for local browser sessions and falls back on standalone servers", async () => {
  resolveBootstrap.mockReturnValue(null);
  vi.stubGlobal("window", { location: { origin: base } });
  const envFetch = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response("c".repeat(48)))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  expect(await managedAppUrl(base, path, { fetchImpl: envFetch })).toBe(
    base + "/_botvis_app/" + "c".repeat(48) + path + "/",
  );
  expect(await managedAppUrl(base, path, { fetchImpl: envFetch })).toBe(base + path + "/");
});
it("leaves remote environments untouched and rejects failed local launches", async () => {
  const request = vi.fn().mockResolvedValue(new Response("", { status: 401 }));
  vi.stubGlobal("fetch", request);
  expect(await managedAppUrl("https://example.org", path)).toBe("https://example.org" + path + "/");
  expect(request).not.toHaveBeenCalled();
  await expect(managedAppUrl(base, path)).rejects.toThrow("401");
});

it.each([404, 405])("does not navigate without a scoped grant on HTTP %i", async (status) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status })));
  await expect(managedAppUrl(base, path)).rejects.toThrow(String(status));
});

it.each([
  [401, "unauthorized"],
  [403, "unauthorized"],
  [503, "unavailable"],
  [502, "unavailable"],
  [200, "ready"],
] as const)(
  "checks the managed app entry before navigation on HTTP %i",
  async (status, expected) => {
    const request = vi.fn().mockResolvedValue(new Response(null, { status }));
    vi.stubGlobal("fetch", request);
    expect(await checkManagedAppEntry(base + path + "/", new AbortController().signal)).toBe(
      expected,
    );
    expect(request).toHaveBeenCalledWith(
      base + path + "/",
      expect.objectContaining({ credentials: "same-origin" }),
    );
    const scopedUrl = base + "/_botvis_app/" + "d".repeat(48) + path + "/";
    await checkManagedAppEntry(scopedUrl, new AbortController().signal);
    expect(request).toHaveBeenLastCalledWith(
      scopedUrl,
      expect.objectContaining({ credentials: "omit" }),
    );
  },
);
