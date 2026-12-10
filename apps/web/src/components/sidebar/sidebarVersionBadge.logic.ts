import type { DesktopUpdateState } from "@t3tools/contracts";

import {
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

export interface VersionBadgePresentation {
  readonly compactVersion: string;
  readonly fullVersion: string;
  readonly targetVersion: string | null;
  readonly tone: VersionBadgeTone;
  readonly downloadPercent: number | null;
  readonly hasUpdateCue: boolean;
  readonly isAppUpdate: boolean;
  readonly otherUpdateCount: number;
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
}): VersionBadgePresentation {
  const fullVersion = normalizeVersionString(
    input.state?.currentVersion?.trim() || input.currentVersion,
  );
  const compactVersion = formatCompactVersionLabel(fullVersion);
  const rawTarget = input.state ? getDesktopUpdateDownloadedVersion(input.state) : null;
  const targetVersion = rawTarget ? normalizeVersionString(rawTarget) : null;
  const downloadPercent = clampPercent(input.state?.downloadPercent);

  let tone: VersionBadgeTone = "idle";
  let isAppUpdate = false;

  if (input.action === "install") {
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
  } else if (input.hasOtherUpdates) {
    tone = "available";
    isAppUpdate = false;
  } else if (input.checking || input.state?.status === "checking") {
    tone = "checking";
  }

  return {
    compactVersion,
    fullVersion,
    targetVersion,
    tone,
    downloadPercent,
    hasUpdateCue:
      tone === "available" || tone === "downloading" || tone === "ready" || tone === "error",
    isAppUpdate,
    otherUpdateCount: Math.max(0, input.otherUpdateCount),
  };
}
