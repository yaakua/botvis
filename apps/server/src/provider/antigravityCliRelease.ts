import {
  antigravityMirrorArchivePrefix,
  normalizeCliMirrorBaseUrl,
} from "@t3tools/shared/cliMirror";
import * as Schema from "effect/Schema";

export const ANTIGRAVITY_CLI_MANIFEST_BASE =
  "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";

const Manifest = Schema.Struct({
  version: Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+$/u)),
  url: Schema.String,
  upstreamUrl: Schema.optional(Schema.String),
  sha512: Schema.String.check(Schema.isPattern(/^[a-fA-F0-9]{128}$/u)),
});
const decodeManifest = Schema.decodeUnknownOption(Manifest);

export interface AntigravityCliReleaseAsset {
  readonly version: string;
  readonly url: string;
  readonly fallbackUrl?: string;
  readonly sha512: string;
  readonly executable: { readonly name: string };
  readonly format: "tar.gz" | "executable";
}

export function antigravityCliTarget(platform: NodeJS.Platform, arch: string, musl = false) {
  if (!["darwin", "linux", "win32"].includes(platform) || !["x64", "arm64"].includes(arch)) {
    return null;
  }
  const os = platform === "win32" ? "windows" : platform;
  return `${os}_${arch === "x64" ? "amd64" : arch}${platform === "linux" && musl ? "_musl" : ""}`;
}

function isValidGoogleAntigravityUrl(url: string, version: string, expectedFile: string): boolean {
  const prefix = `https://storage.googleapis.com/antigravity-public/antigravity-cli/${version}-`;
  if (!url.startsWith(prefix)) return false;
  const rest = url.slice(prefix.length);
  return /^\d+\//u.test(rest) && rest.replace(/^\d+\//u, "") === expectedFile;
}

function isValidMirrorAntigravityUrl(
  url: string,
  version: string,
  expectedFile: string,
  mirrorBaseUrl: string | null,
): boolean {
  if (!mirrorBaseUrl) return false;
  return url === `${antigravityMirrorArchivePrefix(mirrorBaseUrl, version)}${expectedFile}`;
}

export function parseAntigravityCliRelease(
  value: unknown,
  platform: NodeJS.Platform,
  arch: string,
  musl = false,
  mirrorBaseUrl?: string | null,
): AntigravityCliReleaseAsset | null {
  const decoded = decodeManifest(value);
  if (decoded._tag === "None" || antigravityCliTarget(platform, arch, musl) === null) return null;
  const manifest = decoded.value;
  const os = platform === "darwin" ? "mac" : platform === "win32" ? "windows" : "linux";
  const cpu = arch === "x64" ? "x64" : "arm64";
  const suffix = platform === "linux" && musl ? "_musl" : "";
  const extension = platform === "win32" ? "exe" : "tar.gz";
  const folder = `${platform === "win32" ? "windows" : platform}-${arch === "arm64" ? "arm" : "x64"}${suffix ? "-musl" : ""}`;
  const expectedFile = `${folder}/cli_${os}_${cpu}${suffix}.${extension}`;
  const normalizedMirror = normalizeCliMirrorBaseUrl(mirrorBaseUrl);
  const isGoogleUrl = isValidGoogleAntigravityUrl(manifest.url, manifest.version, expectedFile);
  const isMirrorUrl = isValidMirrorAntigravityUrl(
    manifest.url,
    manifest.version,
    expectedFile,
    normalizedMirror,
  );
  if (!isGoogleUrl && !isMirrorUrl) {
    return null;
  }
  const fallbackUrl =
    isMirrorUrl &&
    manifest.upstreamUrl &&
    isValidGoogleAntigravityUrl(manifest.upstreamUrl, manifest.version, expectedFile)
      ? manifest.upstreamUrl
      : undefined;
  return {
    version: manifest.version,
    url: manifest.url,
    ...(fallbackUrl ? { fallbackUrl } : {}),
    sha512: manifest.sha512.toLowerCase(),
    executable: { name: platform === "win32" ? "agy.exe" : "antigravity" },
    format: platform === "win32" ? "executable" : "tar.gz",
  };
}
