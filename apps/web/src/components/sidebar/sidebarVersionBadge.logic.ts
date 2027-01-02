import type { DesktopUpdateState } from "@t3tools/contracts";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";
import {
  desktopOTA,
  getDesktopUpdateDownloadedVersion,
  type DesktopUpdateButtonAction,
} from "../desktopUpdate.logic";

export type VersionBadgeTone =
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "ready"
  | "error";

export type VersionBadgeUpdateScope =
  | "none"
  | "local-client"
  | "remote-host"
  | "both"
  | "providers";

export type LocalClientPlatformKind = "windows" | "mac" | "linux" | "desktop" | "web";

export interface VersionBadgePresentation {
  readonly compactVersion: string;
  readonly fullVersion: string;
  readonly nativeVersion: string;
  readonly targetVersion: string | null;
  readonly tone: VersionBadgeTone;
  readonly downloadPercent: number | null;
  readonly hasUpdateCue: boolean;
  readonly isAppUpdate: boolean;
  readonly otherUpdateCount: number;
  readonly updateScope: VersionBadgeUpdateScope;
  readonly showTargetDistinction: boolean;
}

/**
 * Identifies the local client platform so update UIs can clearly tell the user
 * whether an update targets this Windows/Mac/Linux desktop client or a remote host.
 */
export function detectLocalClientPlatformKind(input: {
  readonly hasDesktopBridge: boolean;
  readonly platform?: string | undefined;
  readonly userAgent?: string | undefined;
}): LocalClientPlatformKind {
  if (!input.hasDesktopBridge) return "web";
  const raw = `${input.platform ?? ""} ${input.userAgent ?? ""}`.toLowerCase();
  if (raw.includes("win")) return "windows";
  if (raw.includes("mac") || raw.includes("darwin")) return "mac";
  if (raw.includes("linux")) return "linux";
  return "desktop";
}

const LOCAL_CLIENT_LABELS: Record<LocalClientPlatformKind, string> = {
  windows: msg("This Windows client"),
  mac: msg("This Mac client"),
  linux: msg("This Linux client"),
  desktop: msg("This desktop client"),
  web: msg("This web client"),
};

export function resolveLocalClientLabel(
  input: {
    readonly hasDesktopBridge: boolean;
    readonly platform?: string | undefined;
    readonly userAgent?: string | undefined;
  },
  resolve: MessageResolver = m,
): string {
  return resolve(LOCAL_CLIENT_LABELS[detectLocalClientPlatformKind(input)]);
}

/**
 * Compares two version strings (ignoring leading `v`).
 * Returns negative when `left < right`, 0 when equal, positive when `left > right`,
 * or `null` when either version cannot be parsed as semver.
 */
export function compareNormalizedVersions(
  left: string | null | undefined,
  right: string | null | undefined,
): number | null {
  const rawLeft = left?.trim().replace(/^[vV]/u, "") ?? "";
  const rawRight = right?.trim().replace(/^[vV]/u, "") ?? "";
  if (!rawLeft || !rawRight) return null;
  const parsedLeft = parseSemver(rawLeft);
  const parsedRight = parseSemver(rawRight);
  if (!parsedLeft || !parsedRight) {
    return rawLeft === rawRight ? 0 : null;
  }
  const compareNightly =
    parsedLeft.prerelease[0] === "nightly" && parsedRight.prerelease[0] === "nightly";
  const leftComparable = compareNightly ? rawLeft : rawLeft.replace(/[-+].*$/u, "");
  const rightComparable = compareNightly ? rawRight : rawRight.replace(/[-+].*$/u, "");
  return compareSemverVersions(leftComparable, rightComparable);
}

/**
 * Formats a semver or prerelease string into a compact topbar label.
 * Strips any leading `v` before adding one, and shortens long nightly
 * timestamps (e.g. `1.1.4-nightly.20261210.42` -> `v1.1.4-nightly`).
 */
export function formatCompactVersionLabel(rawVersion: string | null | undefined): string {
  const normalized = normalizeVersionString(rawVersion);
  const nightlyMatch = /^(\d+\.\d+\.\d+-nightly)\..+$/u.exec(normalized);
  if (nightlyMatch) {
    return `v${nightlyMatch[1]}`;
  }
  const prereleaseMatch = /^(\d+\.\d+\.\d+-[A-Za-z]+)\..+$/u.exec(normalized);
  if (prereleaseMatch) {
    return `v${prereleaseMatch[1]}`;
  }
  return `v${normalized}`;
}

export function normalizeVersionString(rawVersion: string | null | undefined): string {
  const trimmed = rawVersion?.trim().replace(/^[vV]/u, "") ?? "";
  return trimmed.length > 0 ? trimmed : "0.0.0";
}

function clampPercent(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, Math.floor(value)));
}

export function resolveVersionBadgePresentation(input: {
  readonly currentVersion: string;
  readonly state: DesktopUpdateState | null;
  readonly action: DesktopUpdateButtonAction;
  readonly hasOtherUpdates: boolean;
  readonly otherUpdateCount: number;
  readonly running: boolean;
  readonly checking: boolean;
  readonly isRemoteHostActive?: boolean;
  readonly hasRemoteHosts?: boolean;
  readonly remoteServerUpdateCount?: number;
  readonly providerUpdateCount?: number;
}): VersionBadgePresentation {
  const nativeVersion = normalizeVersionString(
    input.state?.currentVersion?.trim() || input.currentVersion,
  );
  const fullVersion = normalizeVersionString(input.state?.webOtaVersion?.trim() || nativeVersion);
  const compactVersion = formatCompactVersionLabel(fullVersion);
  const ota = desktopOTA(input.state);
  const rawTarget =
    ota?.version || (input.state ? getDesktopUpdateDownloadedVersion(input.state) : null);
  const targetVersion = rawTarget ? normalizeVersionString(rawTarget) : null;
  const downloadPercent = clampPercent(input.state?.downloadPercent);
  const remoteServerUpdateCount = Math.max(0, input.remoteServerUpdateCount ?? 0);
  const providerUpdateCount = Math.max(0, input.providerUpdateCount ?? 0);
  const showTargetDistinction = Boolean(
    input.isRemoteHostActive || input.hasRemoteHosts || remoteServerUpdateCount > 0,
  );

  let tone: VersionBadgeTone = "idle";
  let isAppUpdate = false;

  if (ota) {
    tone =
      ota.phase === "waiting"
        ? "ready"
        : ota.phase === "checking"
          ? "checking"
          : ota.phase === "error"
            ? "error"
            : "downloading";
    isAppUpdate = ota.phase !== "checking";
  } else if (input.action === "install") {
    tone = "ready";
    isAppUpdate = true;
  } else if (input.state?.status === "downloading" || input.running) {
    tone = "downloading";
    isAppUpdate = input.state?.status === "downloading";
  } else if (input.action === "download") {
    tone = "available";
    isAppUpdate = true;
  } else if (input.state?.status === "error" && input.state.errorContext !== null) {
    tone = "error";
    isAppUpdate = true;
  } else if (input.hasOtherUpdates || remoteServerUpdateCount > 0) {
    tone = "available";
    isAppUpdate = false;
  } else if (input.checking || input.state?.status === "checking") {
    tone = "checking";
  }

  let updateScope: VersionBadgeUpdateScope = "none";
  if (isAppUpdate && remoteServerUpdateCount > 0 && tone !== "error") {
    updateScope = "both";
  } else if (isAppUpdate) {
    updateScope = "local-client";
  } else if (remoteServerUpdateCount > 0) {
    updateScope = "remote-host";
  } else if (input.hasOtherUpdates || providerUpdateCount > 0) {
    updateScope = "providers";
  }

  return {
    compactVersion,
    fullVersion,
    nativeVersion,
    targetVersion,
    tone,
    downloadPercent,
    hasUpdateCue:
      tone === "available" || tone === "downloading" || tone === "ready" || tone === "error",
    isAppUpdate,
    otherUpdateCount: Math.max(0, input.otherUpdateCount),
    updateScope,
    showTargetDistinction,
  };
}
