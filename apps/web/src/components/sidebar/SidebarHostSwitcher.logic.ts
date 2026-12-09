import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import {
  type EnvironmentId,
  type EnvironmentMachineKind,
} from "@t3tools/contracts";

export interface HostSwitcherSourceEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly isLocal: boolean;
  readonly enabled: boolean;
  readonly phase: EnvironmentConnectionPhase;
  readonly displayUrl: string | null;
  readonly machineKind: EnvironmentMachineKind;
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
      ? (sorted.find(
          (host) => host.environmentId === input.preferredHostId && host.enabled,
        ) ?? null)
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
