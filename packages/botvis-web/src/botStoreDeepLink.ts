export interface ParsedBotStoreDeepLink {
  readonly slug: string;
  readonly version?: string | undefined;
  readonly source?: string | undefined;
  readonly autoInstall?: boolean | undefined;
}

function parseAutoInstallFlag(params: URLSearchParams): boolean | undefined {
  const raw = params.get("autoInstall")?.trim().toLowerCase();
  if (!raw) return undefined;
  if (raw === "1" || raw === "true" || raw === "yes") return true;
  if (raw === "0" || raw === "false" || raw === "no") return false;
  return undefined;
}

/**
 * Parses `botvis://store/install/<slug>`, `botvis-dev://store/install/<slug>`,
 * or Web URL query / hash fallback parameters (`?install=<slug>`, `?botvisInstall=<slug>`,
 * `#/bot-store?install=<slug>`).
 */
export function parseBotStoreInstallDeepLink(input: {
  readonly href?: string | null | undefined;
  readonly search?: string | null | undefined;
  readonly hash?: string | null | undefined;
}): ParsedBotStoreDeepLink | null {
  const rawHref = input.href?.trim() ?? "";
  if (/^botvis(?:-dev)?:\/\//iu.test(rawHref)) {
    try {
      const parsed = new URL(rawHref);
      const host = parsed.hostname.toLowerCase();
      const segs = parsed.pathname
        .split("/")
        .map((s) => s.trim())
        .filter(Boolean);
      if (host === "store" && segs[0]?.toLowerCase() === "install" && segs[1]) {
        const autoInstall = parseAutoInstallFlag(parsed.searchParams);
        return {
          slug: decodeURIComponent(segs[1]),
          version: parsed.searchParams.get("version")?.trim() || undefined,
          source: parsed.searchParams.get("source")?.trim() || undefined,
          ...(autoInstall !== undefined ? { autoInstall } : {}),
        };
      }
      if (host === "store" && segs.length === 1 && segs[0]) {
        const autoInstall = parseAutoInstallFlag(parsed.searchParams);
        return {
          slug: decodeURIComponent(segs[0]),
          version: parsed.searchParams.get("version")?.trim() || undefined,
          source: parsed.searchParams.get("source")?.trim() || undefined,
          ...(autoInstall !== undefined ? { autoInstall } : {}),
        };
      }
    } catch {
      return null;
    }
    return null;
  }

  const checkSearchParams = (qs: string): ParsedBotStoreDeepLink | null => {
    const trimmed = qs.replace(/^\?/u, "").trim();
    if (!trimmed) return null;
    const params = new URLSearchParams(trimmed);
    const rawInstall =
      params.get("install")?.trim() ||
      params.get("botvisInstall")?.trim() ||
      params.get("storeInstall")?.trim() ||
      "";
    if (!rawInstall) return null;
    // Allow passing full botvis:// URL inside query param too
    if (/^botvis(?:-dev)?:\/\//iu.test(rawInstall)) {
      return parseBotStoreInstallDeepLink({ href: rawInstall });
    }
    const autoInstall = parseAutoInstallFlag(params);
    return {
      slug: rawInstall,
      version: params.get("version")?.trim() || undefined,
      source: params.get("source")?.trim() || undefined,
      ...(autoInstall !== undefined ? { autoInstall } : {}),
    };
  };

  if (input.search) {
    const fromSearch = checkSearchParams(input.search);
    if (fromSearch) return fromSearch;
  }

  if (input.hash) {
    const qIdx = input.hash.indexOf("?");
    if (qIdx >= 0) {
      const fromHash = checkSearchParams(input.hash.slice(qIdx + 1));
      if (fromHash) return fromHash;
    }
  }

  if (rawHref && /^https?:\/\//iu.test(rawHref)) {
    try {
      const u = new URL(rawHref);
      const fromSearch = checkSearchParams(u.search);
      if (fromSearch) return fromSearch;
      if (u.hash.includes("?")) {
        const fromHash = checkSearchParams(u.hash.slice(u.hash.indexOf("?") + 1));
        if (fromHash) return fromHash;
      }
    } catch {
      return null;
    }
  }

  return null;
}
