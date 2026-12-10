import * as Schema from "effect/Schema";

export const DEFAULT_CLI_MIRROR_BASE_URL = "https://downloads.botvis.dev/cli";
const CLI_MIRROR_BASE_URL_ENV = "BOTVIS_CLI_MIRROR_URL";

const DISABLED_VALUES = new Set(["0", "false", "off", "none", "disabled"]);

/**
 * Resolves the active Botvis R2 CLI mirror base URL from environment variables.
 * Defaults to `https://downloads.botvis.dev/cli`. Setting `BOTVIS_CLI_MIRROR_URL`
 * to `off` / `none` / `false` / `0` disables the mirror and uses upstream directly.
 */
export function resolveCliMirrorBaseUrl(
  env: Readonly<Record<string, string | undefined>> = {},
): string | null {
  const raw = env[CLI_MIRROR_BASE_URL_ENV]?.trim();
  if (!raw) return DEFAULT_CLI_MIRROR_BASE_URL;
  if (DISABLED_VALUES.has(raw.toLowerCase())) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return DEFAULT_CLI_MIRROR_BASE_URL;
    }
    return parsed.toString().replace(/\/+$/u, "");
  } catch {
    return DEFAULT_CLI_MIRROR_BASE_URL;
  }
}

export function normalizeCliMirrorBaseUrl(baseUrl: string | null | undefined): string | null {
  if (baseUrl === null || baseUrl === undefined) return null;
  const trimmed = baseUrl.trim();
  if (!trimmed || DISABLED_VALUES.has(trimmed.toLowerCase())) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.toString().replace(/\/+$/u, "");
  } catch {
    return null;
  }
}

export function buildDownloadCandidateUrls(
  mirrorUrl: string | null | undefined,
  upstreamUrl: string,
): ReadonlyArray<string> {
  const urls: string[] = [];
  if (mirrorUrl && mirrorUrl.trim().length > 0) {
    urls.push(mirrorUrl.trim());
  }
  if (!urls.includes(upstreamUrl)) {
    urls.push(upstreamUrl);
  }
  return urls;
}

export function codexMirrorLatestUrl(baseUrl: string): string {
  return `${baseUrl}/codex/latest.json`;
}

export function codexMirrorArchiveUrl(baseUrl: string, version: string, target: string): string {
  return `${baseUrl}/codex/v${version}/codex-package-${target}.tar.gz`;
}

export function codexMirrorInstallScriptUrl(
  baseUrl: string,
  platform: "windows" | "posix",
): string {
  return `${baseUrl}/codex/install.${platform === "windows" ? "ps1" : "sh"}`;
}

export function opencodeMirrorLatestUrl(baseUrl: string): string {
  return `${baseUrl}/opencode/latest.json`;
}

export function opencodeMirrorArchiveUrl(
  baseUrl: string,
  version: string,
  fileName: string,
): string {
  return `${baseUrl}/opencode/v${version}/${fileName}`;
}

export function antigravityMirrorManifestUrl(baseUrl: string, target: string): string {
  return `${baseUrl}/antigravity/manifests/${target}.json`;
}

export function antigravityMirrorArchivePrefix(baseUrl: string, version: string): string {
  return `${baseUrl}/antigravity/v${version}/`;
}

export function claudeMirrorChannelUrl(baseUrl: string, channel: "latest" | "stable"): string {
  return `${baseUrl}/claude/claude-code-releases/${channel}`;
}

export function claudeMirrorInstallScriptUrl(
  baseUrl: string,
  platform: "windows" | "posix",
): string {
  return `${baseUrl}/claude/install.${platform === "windows" ? "ps1" : "sh"}`;
}

export function deviceToolMirrorManifestUrl(
  baseUrl: string,
  toolName: string,
  version: string,
): string {
  return `${baseUrl}/device-tools/${toolName}/v${version}/manifest.json`;
}

const SemverString = Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/u));
const Sha256String = Schema.String.check(Schema.isPattern(/^[a-fA-F0-9]{64}$/u));

export const DeviceToolMirrorTargetAssetSchema = Schema.Struct({
  target: Schema.String,
  fileName: Schema.String,
  url: Schema.String,
  sha256: Sha256String,
  archiveBytes: Schema.Number,
});

export const DeviceToolMirrorManifestSchema = Schema.Struct({
  name: Schema.String,
  version: SemverString,
  updatedAt: Schema.optional(Schema.String),
  targets: Schema.Record(Schema.String, DeviceToolMirrorTargetAssetSchema),
});

export const CodexMirrorTargetAssetSchema = Schema.Struct({
  target: Schema.String,
  fileName: Schema.String,
  url: Schema.String,
  upstreamUrl: Schema.optional(Schema.String),
  sha256: Sha256String,
  archiveBytes: Schema.optional(Schema.NullOr(Schema.Number)),
});

export const CodexMirrorLatestManifestSchema = Schema.Struct({
  version: SemverString,
  updatedAt: Schema.optional(Schema.String),
  targets: Schema.Record(Schema.String, CodexMirrorTargetAssetSchema),
});

export const OpenCodeMirrorTargetAssetSchema = Schema.Struct({
  fileName: Schema.String,
  url: Schema.String,
  upstreamUrl: Schema.optional(Schema.String),
  sha256: Sha256String,
  archiveBytes: Schema.Number,
});

export const OpenCodeMirrorLatestManifestSchema = Schema.Struct({
  version: SemverString,
  updatedAt: Schema.optional(Schema.String),
  targets: Schema.Record(Schema.String, OpenCodeMirrorTargetAssetSchema),
});
