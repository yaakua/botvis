import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import {
  type AuthClientMetadataDeviceType,
  type AuthClientSession,
  type EnvironmentId,
  type EnvironmentMachineKind,
} from "@t3tools/contracts";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import type { RemotePairingResult } from "../settings/RemoteRelayCard.logic";

export interface HostSwitcherSourceEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly isLocal: boolean;
  readonly enabled: boolean;
  readonly phase: EnvironmentConnectionPhase;
  readonly displayUrl: string | null;
  readonly machineKind: EnvironmentMachineKind;
  readonly serverVersion?: string | null;
}

export interface HostSwitcherItem extends HostSwitcherSourceEnvironment {
  readonly online: boolean;
  readonly active: boolean;
  readonly statusLabel: string;
}

export interface HostSwitcherState {
  readonly hosts: ReadonlyArray<HostSwitcherItem>;
  readonly activeHost: HostSwitcherItem | null;
  readonly onlineCount: number;
  readonly totalCount: number;
  readonly hasMultipleHosts: boolean;
}

/**
 * Determines whether the host switcher should be visibly pinned in the sidebar.
 * When running locally, Botvis keeps it hidden by default unless explicitly opted in;
 * whenever the active running environment is a remote host, it is always shown so the
 * user can tell immediately they are operating on a remote machine.
 */
export function shouldPinHostSwitcherInSidebar(input: {
  readonly hasBotvisFeature: boolean;
  readonly sidebarHostSwitcherEnabled: boolean;
  readonly isRemoteHostActive: boolean;
}): boolean {
  if (!input.hasBotvisFeature) return true;
  return input.sidebarHostSwitcherEnabled || input.isRemoteHostActive;
}

export type ConnectedDeviceSource = "upstream" | "gateway";

export interface ConnectedDeviceItem {
  readonly sessionId: string;
  readonly source: ConnectedDeviceSource;
  readonly label: string;
  readonly detail: string | null;
  readonly deviceType: AuthClientMetadataDeviceType;
  readonly connected: boolean;
  readonly statusLabel: string;
  readonly lastConnectedAt: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readTrimmedString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeDeviceType(value: unknown): AuthClientMetadataDeviceType {
  const normalized = readTrimmedString(value)?.toLowerCase();
  switch (normalized) {
    case "mobile":
    case "phone":
    case "ios":
    case "android":
      return "mobile";
    case "tablet":
    case "ipad":
      return "tablet";
    case "desktop":
      return "desktop";
    case "bot":
      return "bot";
    default:
      return "unknown";
  }
}

function fallbackDeviceLabel(
  deviceType: AuthClientMetadataDeviceType,
  subject: string | null,
): string {
  if (subject && subject !== "remote-device" && subject !== "cloud-connect") {
    return subject;
  }
  switch (deviceType) {
    case "mobile":
      return "手机设备";
    case "tablet":
      return "平板设备";
    case "desktop":
      return "远程桌面";
    case "bot":
      return m(msg("Bot 客户端"));
    default:
      return "已连接设备";
  }
}

function buildDeviceLabelAndDetail(input: {
  readonly label: string | null;
  readonly os: string | null;
  readonly browser: string | null;
  readonly ipAddress: string | null;
  readonly deviceType: AuthClientMetadataDeviceType;
  readonly subject: string | null;
}): { readonly label: string; readonly detail: string | null } {
  const osBrowser = [input.os, input.browser].filter((v): v is string => v !== null).join(" · ");
  const primaryLabel =
    input.label ??
    (osBrowser.length > 0 ? osBrowser : fallbackDeviceLabel(input.deviceType, input.subject));

  const detailParts: string[] = [];
  if (input.label && osBrowser.length > 0) {
    detailParts.push(osBrowser);
  }
  if (input.ipAddress) {
    detailParts.push(input.ipAddress);
  }

  return {
    label: primaryLabel,
    detail: detailParts.length > 0 ? detailParts.join(" · ") : null,
  };
}

function deviceTypeSortRank(deviceType: AuthClientMetadataDeviceType): number {
  switch (deviceType) {
    case "mobile":
      return 0;
    case "tablet":
      return 1;
    case "desktop":
      return 2;
    default:
      return 3;
  }
}

function parseTimestampMs(iso: string | null): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function parseGatewayConnectedDevices(raw: unknown): ReadonlyArray<ConnectedDeviceItem> {
  if (!isRecord(raw)) return [];
  const rawList = Array.isArray(raw.devices)
    ? raw.devices
    : Array.isArray(raw.sessions)
      ? raw.sessions
      : [];

  const items: ConnectedDeviceItem[] = [];
  for (const entry of rawList) {
    if (!isRecord(entry)) continue;
    if (entry.current === true) continue;
    if (readTrimmedString(entry.revokedAt) !== null) continue;

    const sessionId = readTrimmedString(entry.sessionId) ?? readTrimmedString(entry.id);
    if (!sessionId) continue;

    const deviceType = normalizeDeviceType(entry.deviceType);
    const label = readTrimmedString(entry.clientLabel) ?? readTrimmedString(entry.label);
    const os = readTrimmedString(entry.os);
    const browser = readTrimmedString(entry.browser);
    const ipAddress = readTrimmedString(entry.ipAddress);
    const subject = readTrimmedString(entry.subject);
    const connected = entry.connected === true;
    const lastConnectedAt = readTrimmedString(entry.lastConnectedAt);

    const formatted = buildDeviceLabelAndDetail({
      label,
      os,
      browser,
      ipAddress,
      deviceType,
      subject,
    });

    items.push({
      sessionId,
      source: "gateway",
      label: formatted.label,
      detail: formatted.detail,
      deviceType,
      connected,
      statusLabel: connected ? m(msg("在线")) : m(msg("已配对")),
      lastConnectedAt,
    });
  }

  return items;
}

export function buildConnectedDevicesList(input: {
  readonly upstreamSessions: ReadonlyArray<AuthClientSession>;
  readonly gatewayDevices: ReadonlyArray<ConnectedDeviceItem>;
}): ReadonlyArray<ConnectedDeviceItem> {
  const byId = new Map<string, ConnectedDeviceItem>();

  for (const session of input.upstreamSessions) {
    if (session.current) continue;
    // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- AuthClientSession.client is device metadata, not an RPC client
    const { client: meta } = session;
    const formatted = buildDeviceLabelAndDetail({
      label: readTrimmedString(meta.label),
      os: readTrimmedString(meta.os),
      browser: readTrimmedString(meta.browser),
      ipAddress: readTrimmedString(meta.ipAddress),
      deviceType: meta.deviceType,
      subject: readTrimmedString(session.subject),
    });
    const lastConnectedAt = session.lastConnectedAt ? String(session.lastConnectedAt) : null;
    byId.set(session.sessionId, {
      sessionId: session.sessionId,
      source: "upstream",
      label: formatted.label,
      detail: formatted.detail,
      deviceType: meta.deviceType,
      connected: session.connected,
      statusLabel: session.connected ? m(msg("在线")) : m(msg("已配对")),
      lastConnectedAt,
    });
  }

  for (const device of input.gatewayDevices) {
    if (!byId.has(device.sessionId)) {
      byId.set(device.sessionId, device);
    }
  }

  return [...byId.values()].toSorted((left, right) => {
    if (left.connected !== right.connected) {
      return left.connected ? -1 : 1;
    }
    const leftRank = deviceTypeSortRank(left.deviceType);
    const rightRank = deviceTypeSortRank(right.deviceType);
    if (leftRank !== rightRank) {
      return leftRank - rightRank;
    }
    const leftTime = parseTimestampMs(left.lastConnectedAt);
    const rightTime = parseTimestampMs(right.lastConnectedAt);
    if (leftTime !== rightTime) {
      return rightTime - leftTime;
    }
    return left.label.localeCompare(right.label);
  });
}

export function buildFallbackPhonePairingResult(input: {
  readonly credential: string;
  readonly expiresAt: string | null;
  readonly baseUrl: string | null;
}): RemotePairingResult {
  const code = input.credential.trim();
  const normalizedBase = input.baseUrl?.trim().replace(/\/+$/u, "") ?? "";
  const pairingUrl = normalizedBase ? `${normalizedBase}#token=${code}` : `#token=${code}`;
  const qrPayload = `botvis://pair?pairingUrl=${encodeURIComponent(pairingUrl)}`;

  return {
    code,
    pairingUrl,
    qrPayload,
    expiresAt: input.expiresAt,
    publicUrl: normalizedBase || null,
  };
}

export function resolveHostStatusLabel(
  phase: EnvironmentConnectionPhase,
  enabled: boolean,
): string {
  if (!enabled) return "已停用";
  switch (phase) {
    case "connected":
      return "在线";
    case "connecting":
      return "连接中";
    case "reconnecting":
      return "重连中";
    case "error":
      return "连接异常";
    case "unsupported":
      return "版本不兼容";
    default:
      return "离线";
  }
}

export function buildHostSwitcherState(input: {
  readonly environments: ReadonlyArray<HostSwitcherSourceEnvironment>;
  readonly preferredHostId: EnvironmentId | null;
}): HostSwitcherState {
  const sorted = [...input.environments].toSorted((left, right) => {
    if (left.isLocal !== right.isLocal) {
      return left.isLocal ? -1 : 1;
    }
    const leftOnline = left.enabled && left.phase === "connected";
    const rightOnline = right.enabled && right.phase === "connected";
    if (leftOnline !== rightOnline) {
      return leftOnline ? -1 : 1;
    }
    if (left.enabled !== right.enabled) {
      return left.enabled ? -1 : 1;
    }
    return left.label.localeCompare(right.label);
  });

  const preferred =
    input.preferredHostId !== null
      ? (sorted.find((host) => host.environmentId === input.preferredHostId && host.enabled) ??
        null)
      : null;

  const fallbackActive =
    preferred ??
    sorted.find((host) => host.isLocal && host.enabled) ??
    sorted.find((host) => host.enabled && host.phase === "connected") ??
    sorted[0] ??
    null;

  const activeHostId = fallbackActive?.environmentId ?? null;

  const hosts: ReadonlyArray<HostSwitcherItem> = sorted.map((host) => {
    const online = host.enabled && host.phase === "connected";
    return {
      ...host,
      online,
      active: host.environmentId === activeHostId,
      statusLabel: resolveHostStatusLabel(host.phase, host.enabled),
    };
  });

  const activeHost = hosts.find((host) => host.active) ?? null;
  const onlineCount = hosts.filter((host) => host.online).length;

  return {
    hosts,
    activeHost,
    onlineCount,
    totalCount: hosts.length,
    hasMultipleHosts: hosts.length >= 2,
  };
}
