import type { DesktopUpdateActionResult, DesktopUpdateState } from "@t3tools/contracts";
import { desktopUpdateChannelOf } from "@t3tools/shared/cliRelease";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../i18n/messages";
import { channelSwitchLabel } from "./sidebar/updateEverything.logic";

export type DesktopUpdateButtonAction = "download" | "install" | "none";

const BOTVIS_WEBSITE_ORIGIN = "https://botvis.dev";
const BOTVIS_DOWNLOADS_ORIGIN = "https://downloads.botvis.dev";
const BOTVIS_DOWNLOAD_PAGE_URL = `${BOTVIS_WEBSITE_ORIGIN}/download/`;
const BOTVIS_GITHUB_RELEASES_BASE_URL = "https://github.com/yaakua/botvis/releases";

export type DesktopDownloadPlatform = "darwin" | "win32" | "linux";

function getBotvisChangelogBaseUrl(locale?: string | null): string {
  const isZh = typeof locale === "string" && locale.trim().toLowerCase().startsWith("zh");
  return `${BOTVIS_WEBSITE_ORIGIN}${isZh ? "/zh/changelog" : "/changelog"}`;
}

/** The download RPC can beat the updater's downloadedVersion event; fall back to the requested version. */
export function getDesktopUpdateDownloadedVersion(
  state: Pick<DesktopUpdateState, "availableVersion" | "downloadedVersion">,
): string | null {
  return state.downloadedVersion ?? state.availableVersion;
}

function detectDesktopDownloadPlatform(
  platformHint?: DesktopDownloadPlatform | null,
): DesktopDownloadPlatform | null {
  if (platformHint) return platformHint;
  if (typeof navigator === "undefined") return null;
  const source = `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`.toLowerCase();
  if (source.includes("mac") || source.includes("darwin")) return "darwin";
  if (source.includes("win")) return "win32";
  if (source.includes("linux")) return "linux";
  return null;
}

const DIRECT_INSTALLER_URL_PATTERN = /\.(dmg|exe|msi|zip|appimage|deb|rpm|tar\.gz|tgz|tar\.xz)$/i;

function isHttpDownloadUrl(value: string | null | undefined): value is string {
  return typeof value === "string" && /^https?:\/\//i.test(value.trim());
}

/** Reports whether a URL points directly to a downloadable desktop installer archive/package. */
export function isDesktopUpdateDirectInstallerUrl(value: string | null | undefined): boolean {
  if (!isHttpDownloadUrl(value)) return false;
  try {
    const parsed = new URL(value.trim());
    return DIRECT_INSTALLER_URL_PATTERN.test(parsed.pathname);
  } catch {
    const stripped = value.trim().split(/[?#]/, 1)[0] ?? "";
    return DIRECT_INSTALLER_URL_PATTERN.test(stripped);
  }
}

/**
 * True when the updater reported an available update without a direct installer artifact
 * (for example, `downloadUrl` fell back to a changelog or release page), so in-app
 * self-update cannot download and install automatically.
 */
export function isDesktopUpdateManualOnly(
  state:
    | Pick<DesktopUpdateState, "status" | "downloadedVersion" | "downloadUrl">
    | null
    | undefined,
): boolean {
  if (!state) return false;
  if (state.status === "downloaded" || Boolean(state.downloadedVersion)) return false;
  return (
    isHttpDownloadUrl(state.downloadUrl) && !isDesktopUpdateDirectInstallerUrl(state.downloadUrl)
  );
}

/**
 * Manual download is a fallback: show it only when automatic update/download failed
 * or when no automatic installer artifact exists for this platform.
 */
export function shouldShowDesktopUpdateManualDownload(
  state:
    | Pick<DesktopUpdateState, "status" | "errorContext" | "downloadedVersion" | "downloadUrl">
    | null
    | undefined,
): boolean {
  if (!state) return false;
  if (state.status === "error" || state.errorContext !== null) return true;
  if (state.status === "available" && isDesktopUpdateManualOnly(state)) return true;
  return false;
}

/** Resolves a direct installer or download page URL for manual update fallback. */
export function getDesktopUpdateManualDownloadUrl(
  state:
    | Pick<
        DesktopUpdateState,
        "availableVersion" | "downloadedVersion" | "downloadUrl" | "hostArch" | "appArch"
      >
    | null
    | undefined,
  platformHint?: DesktopDownloadPlatform | null,
): string {
  if (isDesktopUpdateDirectInstallerUrl(state?.downloadUrl)) {
    return state!.downloadUrl!.trim();
  }
  const rawVersion = state ? getDesktopUpdateDownloadedVersion(state) : null;
  const normalizedVersion = rawVersion?.trim().replace(/^[vV]/, "") ?? "";
  if (normalizedVersion.length > 0) {
    const encodedVersion = encodeURIComponent(normalizedVersion);
    const platform = detectDesktopDownloadPlatform(platformHint);
    if (platform === "darwin") {
      const arch = state?.hostArch === "arm64" || state?.appArch === "arm64" ? "arm64" : "x64";
      return `${BOTVIS_DOWNLOADS_ORIGIN}/v${encodedVersion}/Botvis-${encodedVersion}-darwin-${arch}.dmg`;
    }
    if (platform === "win32") {
      return `${BOTVIS_DOWNLOADS_ORIGIN}/v${encodedVersion}/Botvis-${encodedVersion}-win32-x64-setup.exe`;
    }
    if (isHttpDownloadUrl(state?.downloadUrl)) {
      return state.downloadUrl.trim();
    }
    return `${BOTVIS_GITHUB_RELEASES_BASE_URL}/tag/v${encodedVersion}`;
  }
  if (isHttpDownloadUrl(state?.downloadUrl)) {
    return state.downloadUrl.trim();
  }
  return BOTVIS_DOWNLOAD_PAGE_URL;
}

/**
 * Release notes URL on the official Botvis website (`botvis.dev/changelog` or `botvis.dev/zh/changelog`)
 * anchored to the exact release version.
 */
export function getDesktopUpdateReleaseUrl(
  version: string | null,
  locale?: string | null,
): string | null {
  const normalizedVersion = version?.trim().replace(/^[vV]/, "");
  if (!normalizedVersion) return null;
  return `${getBotvisChangelogBaseUrl(locale)}#v${encodeURIComponent(normalizedVersion)}`;
}

export function getDesktopUpdateReleaseHistoryUrl(locale?: string | null): string {
  return getBotvisChangelogBaseUrl(locale);
}

export function desktopOTA(state: DesktopUpdateState | null | undefined) {
  // A native installer may be required for this version. Never replace its actions with a bundle restart.
  if (
    !state?.enabled ||
    state.installing ||
    state.status === "downloading" ||
    state.availableVersion ||
    state.downloadedVersion
  )
    return undefined;
  return state.ota;
}

export function describeDesktopOTA(
  ota: NonNullable<DesktopUpdateState["ota"]>,
  resolve: MessageResolver = m,
) {
  switch (ota.phase) {
    case "checking":
      return resolve(msg("Checking for updates…"));
    case "downloading":
      return resolve(msg("Downloading client v{version}…", { version: ota.version }));
    case "applying":
      return resolve(msg("Applying update {version}…", { version: ota.version }));
    case "waiting":
      return resolve(
        msg("Update {version} downloaded. Will install automatically when tasks finish.", {
          version: ota.version,
        }),
      );
    case "error":
      return resolve(msg("Update failed. Check for updates to retry."));
  }
}

export function desktopOTATaskCount(count: number, resolve: MessageResolver = m) {
  return resolve(msg("Active tasks: {count}", { count }));
}

export function resolveDesktopUpdateButtonAction(
  state: DesktopUpdateState,
): DesktopUpdateButtonAction {
  if (
    state.downloadedVersion &&
    (state.status === "downloaded" ||
      (state.status === "error" &&
        (state.errorContext === null || state.errorContext === "install")))
  ) {
    return "install";
  }
  if (state.status === "available") {
    return "download";
  }
  if (state.status === "error") {
    if (state.errorContext === "download" && state.availableVersion) {
      return "download";
    }
  }
  return "none";
}

export function shouldShowArm64IntelBuildWarning(state: DesktopUpdateState | null): boolean {
  return state?.hostArch === "arm64" && state.appArch === "x64";
}

export function isDesktopUpdateButtonDisabled(state: DesktopUpdateState | null): boolean {
  return state?.status === "downloading" || Boolean(state?.installing);
}

export function getArm64IntelBuildWarningDescription(
  state: DesktopUpdateState,
  resolve: MessageResolver = m,
): string {
  if (!shouldShowArm64IntelBuildWarning(state)) {
    return resolve(msg("This install is using the correct architecture."));
  }

  const action = resolveDesktopUpdateButtonAction(state);
  if (action === "download") {
    return resolve(
      msg(
        "This Mac has Apple Silicon, but Botvis is still running the Intel build under Rosetta. Download the available update to switch to the native Apple Silicon build.",
      ),
    );
  }
  if (action === "install") {
    return resolve(
      msg(
        "This Mac has Apple Silicon, but Botvis is still running the Intel build under Rosetta. Restart to install the downloaded Apple Silicon build.",
      ),
    );
  }
  return resolve(
    msg(
      "This Mac has Apple Silicon, but Botvis is still running the Intel build under Rosetta. The next app update will replace it with the native Apple Silicon build.",
    ),
  );
}

export type DesktopUpdateDownloadProgressFields = Pick<
  DesktopUpdateState,
  | "downloadPercent"
  | "downloadedBytes"
  | "downloadTotalBytes"
  | "downloadBytesPerSecond"
  | "downloadPhase"
>;

export type DesktopUpdateInstallProgressFields = Pick<
  DesktopUpdateState,
  "installPercent" | "installPhase"
>;

export function normalizeDesktopUpdateProgressPercent(
  percent: number | null | undefined,
): number | null {
  if (typeof percent !== "number" || !Number.isFinite(percent)) return null;
  return Math.min(100, Math.max(0, Math.round(percent)));
}

export function formatDesktopUpdateInstallDetail(
  state: DesktopUpdateInstallProgressFields | null | undefined,
  resolve: MessageResolver = m,
): string | null {
  if (!state) return null;
  const percent = normalizeDesktopUpdateProgressPercent(state.installPercent);
  const phaseLabel =
    state.installPhase === "preparing"
      ? resolve(msg("Preparing update…"))
      : state.installPhase === "extracting"
        ? resolve(msg("Extracting new version…"))
        : state.installPhase === "verifying"
          ? resolve(msg("Verifying update…"))
          : state.installPhase === "restarting"
            ? resolve(msg("Restarting Botvis…"))
            : null;
  if (phaseLabel && percent !== null) {
    return `${phaseLabel} · ${percent}%`;
  }
  if (phaseLabel) return phaseLabel;
  if (percent !== null) return `${percent}%`;
  return null;
}

function formatUpdateTransferBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"] as const;
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const decimals = unitIndex === 0 ? 0 : value >= 100 ? 0 : 1;
  return `${value.toFixed(decimals)} ${units[unitIndex]}`;
}

function formatUpdateTransferSpeed(bytesPerSecond: number): string {
  return `${formatUpdateTransferBytes(bytesPerSecond)}/s`;
}

function hasDesktopUpdateDownloadTelemetry(state: DesktopUpdateDownloadProgressFields): boolean {
  return (
    state.downloadPhase === "retrying" ||
    state.downloadPhase === "fallback_direct" ||
    (typeof state.downloadedBytes === "number" &&
      (state.downloadedBytes > 0 ||
        (typeof state.downloadTotalBytes === "number" && state.downloadTotalBytes > 0))) ||
    (typeof state.downloadBytesPerSecond === "number" && state.downloadBytesPerSecond > 0)
  );
}

export function composeDesktopUpdateDownloadDetail(
  state: DesktopUpdateDownloadProgressFields,
  labels: {
    readonly starting: string;
    readonly percentOnly: (percent: number) => string;
    readonly retrying: string;
    readonly fallbackDirect: string;
  },
): string {
  const phasePrefix =
    state.downloadPhase === "fallback_direct"
      ? labels.fallbackDirect
      : state.downloadPhase === "retrying"
        ? labels.retrying
        : null;

  const hasBytes =
    typeof state.downloadedBytes === "number" &&
    state.downloadedBytes >= 0 &&
    (state.downloadedBytes > 0 ||
      (typeof state.downloadTotalBytes === "number" && state.downloadTotalBytes > 0));
  const bytesPart = hasBytes
    ? typeof state.downloadTotalBytes === "number" && state.downloadTotalBytes > 0
      ? `${formatUpdateTransferBytes(state.downloadedBytes!)} / ${formatUpdateTransferBytes(state.downloadTotalBytes)}`
      : formatUpdateTransferBytes(state.downloadedBytes!)
    : null;

  const speedPart =
    phasePrefix === null &&
    typeof state.downloadBytesPerSecond === "number" &&
    state.downloadBytesPerSecond > 0
      ? formatUpdateTransferSpeed(state.downloadBytesPerSecond)
      : null;

  const percent =
    typeof state.downloadPercent === "number" ? Math.floor(state.downloadPercent) : null;

  if (phasePrefix === null && bytesPart === null && speedPart === null) {
    return percent === null ? labels.starting : labels.percentOnly(percent);
  }

  const parts: string[] = [];
  if (phasePrefix !== null) parts.push(phasePrefix);
  if (percent !== null) parts.push(`${percent}%`);
  if (bytesPart !== null) parts.push(bytesPart);
  if (speedPart !== null) parts.push(speedPart);
  return parts.join(" · ");
}

export function formatDesktopUpdateDownloadDetail(
  state: DesktopUpdateDownloadProgressFields,
  resolve: MessageResolver = m,
): string {
  return composeDesktopUpdateDownloadDetail(state, {
    starting: resolve(msg("Starting the download")),
    percentOnly: (percent) => resolve(msg("{percent}% downloaded", { percent })),
    retrying: resolve(msg("Retrying download…")),
    fallbackDirect: resolve(msg("Switching to direct connection…")),
  });
}

export function getDesktopUpdateButtonTooltip(
  state: DesktopUpdateState,
  resolve: MessageResolver = m,
): string {
  const ota = desktopOTA(state);
  if (ota) return describeDesktopOTA(ota, resolve);
  if (
    state.notAppliedVersion !== undefined &&
    (state.status === "available" || state.status === "downloaded") &&
    getDesktopUpdateDownloadedVersion(state) === state.notAppliedVersion
  ) {
    return resolve(
      msg("Update {version} did not apply. Click to retry.", { version: state.notAppliedVersion }),
    );
  }
  if (
    (state.status === "available" || state.status === "error") &&
    state.errorContext === "download" &&
    state.availableVersion
  ) {
    return resolve(
      msg("Download failed for {version}. Click to retry.", { version: state.availableVersion }),
    );
  }
  if (state.status === "available") {
    return state.availableVersion === null
      ? resolve(msg("Update available ready to download"))
      : resolve(msg("Update {version} ready to download", { version: state.availableVersion }));
  }
  if (state.status === "downloading") {
    if (hasDesktopUpdateDownloadTelemetry(state)) {
      return resolve(
        msg("Downloading update ({detail})", {
          detail: formatDesktopUpdateDownloadDetail(state, resolve),
        }),
      );
    }
    return typeof state.downloadPercent === "number"
      ? resolve(
          msg("Downloading update ({percent}%)", { percent: Math.floor(state.downloadPercent) }),
        )
      : resolve(msg("Downloading update"));
  }
  if (state.status === "downloaded") {
    const version = state.downloadedVersion ?? state.availableVersion;
    if (state.installing) {
      const installDetail = formatDesktopUpdateInstallDetail(state, resolve);
      if (installDetail) {
        return version === null
          ? resolve(msg("Installing update ({detail})", { detail: installDetail }))
          : resolve(
              msg("Installing update {version} ({detail})", {
                version,
                detail: installDetail,
              }),
            );
      }
      return version === null
        ? resolve(msg("Installing update… Botvis will restart automatically."))
        : resolve(
            msg("Installing update {version}… Botvis will restart automatically.", {
              version,
            }),
          );
    }
    if (state.installPendingIdle) {
      return version === null
        ? resolve(msg("Update downloaded. Will install automatically when tasks finish."))
        : resolve(
            msg("Update {version} downloaded. Will install automatically when tasks finish.", {
              version,
            }),
          );
    }
    return version === null
      ? resolve(msg("Update ready downloaded. Click to restart and install."))
      : resolve(msg("Update {version} downloaded. Click to restart and install.", { version }));
  }
  if (state.status === "error") {
    if (state.errorContext === "install" && state.downloadedVersion) {
      return resolve(
        msg("Install failed for {version}. Click to retry.", { version: state.downloadedVersion }),
      );
    }
    if (state.downloadedVersion) {
      return resolve(
        msg("Update {version} downloaded. Click to restart and install.", {
          version: state.downloadedVersion,
        }),
      );
    }
    return state.message ?? resolve(msg("Update failed"));
  }
  // The updater discards every release of the other track, so "up to date" would be false here.
  const buildChannel = desktopUpdateChannelOf(state.currentVersion);
  if (state.status === "up-to-date" && buildChannel !== state.channel) {
    return resolve(
      msg(
        "This {build} build ignores {track} releases. Review the update track in Settings to finish the switch.",
        {
          build: channelSwitchLabel(buildChannel, resolve),
          track: channelSwitchLabel(state.channel, resolve),
        },
      ),
    );
  }
  return resolve(msg("Up to date"));
}

export function getDesktopUpdateInstallConfirmationMessage(
  state: Pick<DesktopUpdateState, "availableVersion" | "downloadedVersion">,
  resolve: MessageResolver = m,
): string {
  const version = state.downloadedVersion ?? state.availableVersion;
  return version
    ? resolve(
        msg(
          "Install update {version} and restart Botvis?\n\nAny running tasks will be interrupted. Make sure you're ready before continuing.",
          { version },
        ),
      )
    : resolve(
        msg(
          "Install update and restart Botvis?\n\nAny running tasks will be interrupted. Make sure you're ready before continuing.",
        ),
      );
}

export function getDesktopUpdateActionError(result: DesktopUpdateActionResult): string | null {
  if (!result.accepted || result.completed) return null;
  if (typeof result.state.message !== "string") return null;
  const message = result.state.message.trim();
  return message.length > 0 ? message : null;
}

export function shouldToastDesktopUpdateActionResult(result: DesktopUpdateActionResult): boolean {
  return getDesktopUpdateActionError(result) !== null;
}

export type DesktopInstallOutcome =
  | { readonly kind: "ok" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "remind-downloaded" };

export function resolveDesktopInstallOutcome(
  result: DesktopUpdateActionResult,
  resolve: MessageResolver = m,
): DesktopInstallOutcome {
  if (result.state.installing) {
    return { kind: "ok" };
  }
  if (result.state.status === "error" && result.state.errorContext === "install") {
    const message = result.state.message?.trim();
    return {
      kind: "error",
      message: message && message.length > 0 ? message : resolve(msg("Install failed.")),
    };
  }
  if (!result.accepted) {
    return { kind: "remind-downloaded" };
  }
  const actionError = shouldToastDesktopUpdateActionResult(result)
    ? getDesktopUpdateActionError(result)
    : null;
  if (actionError) {
    return { kind: "error", message: actionError };
  }
  return { kind: "ok" };
}

export function isDesktopUpdateCheckBusy(
  state: Pick<DesktopUpdateState, "status" | "installing" | "ota"> | null | undefined,
): boolean {
  return (
    Boolean(state?.ota && state.ota.phase !== "error") ||
    state?.status === "checking" ||
    state?.status === "downloading" ||
    Boolean(state?.installing)
  );
}

export function canCheckForUpdate(state: DesktopUpdateState | null): boolean {
  if (!state || !state.enabled || state.installing) return false;
  return (
    state.status !== "checking" && state.status !== "downloading" && state.status !== "disabled"
  );
}

/** `managedDenial` is this machine's policy refusing updates (`managedUpdatesDenial`); it wins. */
export function getDesktopUpdateDisabledReason(
  state: Pick<DesktopUpdateState, "enabled" | "status" | "message"> | null,
  managedDenial?: string,
  resolve: MessageResolver = m,
): string | null {
  if (managedDenial !== undefined) return managedDenial;
  if (!state || (state.enabled && state.status !== "disabled")) return null;
  return (
    state.message?.trim() || resolve(msg("Automatic updates are not available in this build."))
  );
}

export function getDesktopUpdateIdleTooltip(
  state: Pick<DesktopUpdateState, "enabled" | "status" | "message"> | null,
  managedDenial?: string,
  resolve: MessageResolver = m,
) {
  const disabledReason = getDesktopUpdateDisabledReason(state, managedDenial, resolve);
  return disabledReason
    ? { title: resolve(msg("Updates unavailable")), detail: disabledReason }
    : { title: resolve(msg("Check for updates")), detail: null };
}
