export const HOST_UPDATE_API_PATHS = {
  state: "/api/botvis/v1/host/update/state",
  check: "/api/botvis/v1/host/update/check",
  download: "/api/botvis/v1/host/update/download",
  install: "/api/botvis/v1/host/update/install",
  applyOta: "/api/botvis/v1/host/update/apply-ota",
  scheduleIdle: "/api/botvis/v1/host/update/schedule-idle",
} as const;

export type HostUpdateOtaPhase = "checking" | "downloading" | "waiting" | "applying" | "error";

export interface HostUpdateOtaState {
  readonly phase: HostUpdateOtaPhase;
  readonly version: string;
  readonly runningTasks: number;
}

export interface HostUpdateReleaseNote {
  readonly version: string;
  readonly items: readonly string[];
  readonly totalItems: number;
  readonly releasedAt?: string | null;
  readonly intro?: string | null;
}

export type HostDesktopUpdateStatus =
  | "disabled"
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "downloaded"
  | "error";

export interface HostDesktopUpdaterState {
  readonly ota: HostUpdateOtaState | null;
  readonly enabled: boolean;
  readonly status: HostDesktopUpdateStatus;
  readonly channel: string;
  readonly currentVersion: string;
  readonly hostArch: string;
  readonly appArch: string;
  readonly runningUnderArm64Translation: boolean;
  readonly availableVersion: string | null;
  readonly downloadedVersion: string | null;
  readonly downloadUrl: string | null;
  readonly releaseNotes: readonly HostUpdateReleaseNote[];
  readonly downloadPercent: number | null;
  readonly downloadedBytes: number | null;
  readonly downloadTotalBytes: number | null;
  readonly downloadBytesPerSecond: number | null;
  readonly downloadPhase: string | null;
  readonly checkedAt: string | null;
  readonly message: string | null;
  readonly errorContext: string | null;
  readonly canRetry: boolean;
  readonly autoDownload: boolean;
  readonly autoInstallOnIdle: boolean;
  readonly installPendingIdle: boolean;
  readonly installing: boolean;
  readonly installPercent: number | null;
  readonly installPhase: string | null;
  readonly webOtaVersion: string | null;
}

export interface RemoteHostUpdateState {
  readonly state: HostDesktopUpdaterState;
  readonly platform: string;
  readonly arch: string;
  readonly otaEnabled: boolean;
  readonly pendingOtaVersion: string | null;
  readonly canSelfInstall: boolean;
  readonly selfInstallUnavailableReason: string | null;
  readonly runningTasksCount: number;
}

export interface RemoteHostUpdateCheckResponse {
  readonly checked: boolean;
  readonly host: RemoteHostUpdateState;
}

export interface RemoteHostUpdateActionResponse {
  readonly accepted: boolean;
  readonly completed: boolean;
  readonly message: string | null;
  readonly host: RemoteHostUpdateState;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asTrimmedString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function parseOtaState(raw: unknown): HostUpdateOtaState | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const phase = asTrimmedString(rec.phase);
  if (
    phase !== "checking" &&
    phase !== "downloading" &&
    phase !== "waiting" &&
    phase !== "applying" &&
    phase !== "error"
  ) {
    return null;
  }
  return {
    phase,
    version: asTrimmedString(rec.version) ?? "",
    runningTasks: Math.max(0, Math.floor(asFiniteNumber(rec.runningTasks) ?? 0)),
  };
}

function parseReleaseNotes(raw: unknown): readonly HostUpdateReleaseNote[] {
  if (!Array.isArray(raw)) return [];
  const notes: HostUpdateReleaseNote[] = [];
  for (const entry of raw) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const version = asTrimmedString(rec.version);
    if (!version) continue;
    const items = Array.isArray(rec.items)
      ? rec.items
          .map((item) => asTrimmedString(item))
          .filter((item): item is string => item !== null)
      : [];
    notes.push({
      version,
      items,
      totalItems: Math.max(
        items.length,
        Math.floor(asFiniteNumber(rec.totalItems) ?? items.length),
      ),
      releasedAt: asTrimmedString(rec.releasedAt),
      intro: asTrimmedString(rec.intro),
    });
  }
  return notes;
}

function normalizeStatus(raw: unknown): HostDesktopUpdateStatus {
  switch (asTrimmedString(raw)) {
    case "disabled":
      return "disabled";
    case "checking":
      return "checking";
    case "up-to-date":
      return "up-to-date";
    case "available":
      return "available";
    case "downloading":
      return "downloading";
    case "downloaded":
      return "downloaded";
    case "error":
      return "error";
    default:
      return "idle";
  }
}

export function parseRemoteHostUpdateState(raw: unknown): RemoteHostUpdateState | null {
  const root = asRecord(raw);
  if (!root) return null;
  const stateRec = asRecord(root.state);
  if (!stateRec) return null;
  const currentVersion = asTrimmedString(stateRec.currentVersion);
  if (!currentVersion) return null;

  return {
    state: {
      ota: parseOtaState(stateRec.ota),
      enabled: asBoolean(stateRec.enabled, false),
      status: normalizeStatus(stateRec.status),
      channel: asTrimmedString(stateRec.channel) ?? "latest",
      currentVersion,
      hostArch: asTrimmedString(stateRec.hostArch) ?? "",
      appArch: asTrimmedString(stateRec.appArch) ?? "",
      runningUnderArm64Translation: asBoolean(stateRec.runningUnderArm64Translation, false),
      availableVersion: asTrimmedString(stateRec.availableVersion),
      downloadedVersion: asTrimmedString(stateRec.downloadedVersion),
      downloadUrl: asTrimmedString(stateRec.downloadUrl),
      releaseNotes: parseReleaseNotes(stateRec.releaseNotes),
      downloadPercent: asFiniteNumber(stateRec.downloadPercent),
      downloadedBytes: asFiniteNumber(stateRec.downloadedBytes),
      downloadTotalBytes: asFiniteNumber(stateRec.downloadTotalBytes),
      downloadBytesPerSecond: asFiniteNumber(stateRec.downloadBytesPerSecond),
      downloadPhase: asTrimmedString(stateRec.downloadPhase),
      checkedAt: asTrimmedString(stateRec.checkedAt),
      message: asTrimmedString(stateRec.message),
      errorContext: asTrimmedString(stateRec.errorContext),
      canRetry: asBoolean(stateRec.canRetry, false),
      autoDownload: asBoolean(stateRec.autoDownload, false),
      autoInstallOnIdle: asBoolean(stateRec.autoInstallOnIdle, false),
      installPendingIdle: asBoolean(stateRec.installPendingIdle, false),
      installing: asBoolean(stateRec.installing, false),
      installPercent: asFiniteNumber(stateRec.installPercent),
      installPhase: asTrimmedString(stateRec.installPhase),
      webOtaVersion: asTrimmedString(stateRec.webOtaVersion),
    },
    platform: asTrimmedString(root.platform) ?? "",
    arch: asTrimmedString(root.arch) ?? "",
    otaEnabled: asBoolean(root.otaEnabled, false),
    pendingOtaVersion: asTrimmedString(root.pendingOtaVersion),
    canSelfInstall: asBoolean(root.canSelfInstall, false),
    selfInstallUnavailableReason: asTrimmedString(root.selfInstallUnavailableReason),
    runningTasksCount: Math.max(0, Math.floor(asFiniteNumber(root.runningTasksCount) ?? 0)),
  };
}

export function parseRemoteHostUpdateCheckResponse(
  raw: unknown,
): RemoteHostUpdateCheckResponse | null {
  const root = asRecord(raw);
  if (!root) return null;
  const host = parseRemoteHostUpdateState(root.host);
  if (!host) return null;
  return {
    checked: asBoolean(root.checked, false),
    host,
  };
}

export function parseRemoteHostUpdateActionResponse(
  raw: unknown,
): RemoteHostUpdateActionResponse | null {
  const root = asRecord(raw);
  if (!root) return null;
  const host = parseRemoteHostUpdateState(root.host);
  if (!host) return null;
  return {
    accepted: asBoolean(root.accepted, false),
    completed: asBoolean(root.completed, false),
    message: asTrimmedString(root.message),
    host,
  };
}

export function shouldPollRemoteHostUpdate(host: RemoteHostUpdateState | null): boolean {
  if (!host) return false;
  const { state } = host;
  if (state.status === "checking" || state.status === "downloading" || state.installing) {
    return true;
  }
  if (state.installPendingIdle && state.status === "downloaded") {
    return true;
  }
  if (
    state.ota &&
    (state.ota.phase === "checking" ||
      state.ota.phase === "downloading" ||
      state.ota.phase === "waiting" ||
      state.ota.phase === "applying")
  ) {
    return true;
  }
  return false;
}

export type RemoteHostUpdatePrimaryAction = "apply-ota" | "install" | "download" | "check" | "none";

export function resolveRemoteHostUpdatePrimaryAction(
  host: RemoteHostUpdateState | null,
): RemoteHostUpdatePrimaryAction {
  if (!host) return "none";
  const { state } = host;
  if (state.ota?.phase === "waiting" || host.pendingOtaVersion) {
    return "apply-ota";
  }
  if (state.installing || state.status === "downloading" || state.status === "checking") {
    return "none";
  }
  if (state.status === "downloaded" && state.downloadedVersion) {
    return host.canSelfInstall ? "install" : "none";
  }
  if (
    (state.status === "available" && state.availableVersion) ||
    (state.status === "error" && state.errorContext === "download" && state.availableVersion)
  ) {
    return "download";
  }
  if (state.enabled || host.otaEnabled) {
    return "check";
  }
  return "none";
}

export function formatHostPlatformLabel(platform: string, arch: string): string {
  const normalizedOs = platform.trim().toLowerCase();
  const osLabel =
    normalizedOs === "darwin"
      ? "macOS"
      : normalizedOs === "windows"
        ? "Windows"
        : normalizedOs === "linux"
          ? "Linux"
          : platform.trim();
  const normalizedArch = arch.trim().toLowerCase();
  const archLabel =
    normalizedArch === "amd64" ? "x64" : normalizedArch === "arm64" ? "arm64" : arch.trim();
  if (osLabel && archLabel) return `${osLabel} · ${archLabel}`;
  return osLabel || archLabel;
}

export function formatHostVersionLabel(version: string | null | undefined): string {
  const trimmed = version?.trim() ?? "";
  if (!trimmed) return "";
  return `v${trimmed.replace(/^[vV]/u, "")}`;
}

export function formatHostTransferStats(input: {
  readonly downloadedBytes: number | null;
  readonly totalBytes: number | null;
  readonly bytesPerSecond: number | null;
  readonly percent: number | null;
}): string {
  const formatMiB = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  const parts: string[] = [];
  if (input.percent !== null) {
    parts.push(`${Math.round(Math.max(0, Math.min(100, input.percent)))}%`);
  }
  if (input.downloadedBytes !== null && input.totalBytes !== null && input.totalBytes > 0) {
    parts.push(`${formatMiB(input.downloadedBytes)} / ${formatMiB(input.totalBytes)}`);
  }
  if (input.bytesPerSecond !== null && input.bytesPerSecond > 0) {
    parts.push(`${formatMiB(input.bytesPerSecond)}/s`);
  }
  return parts.join(" · ");
}

export function hasRemoteHostPendingUpdate(host: RemoteHostUpdateState | null): boolean {
  if (!host) return false;
  const { state } = host;
  return (
    state.status === "available" ||
    state.status === "downloading" ||
    state.status === "downloaded" ||
    state.installing ||
    host.pendingOtaVersion !== null ||
    state.ota?.phase === "downloading" ||
    state.ota?.phase === "waiting" ||
    state.ota?.phase === "applying"
  );
}
