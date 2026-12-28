import { useAtomValue } from "@effect/atom-react";
import type { ConnectionCatalogEntry } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { isDesktopLocalConnectionTarget } from "../connection/desktopLocal";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { localEnvironmentIdAtom, primaryEnvironmentIdAtom } from "./primaryEnvironment";

const ACTIVE_HOST_STORAGE_KEY = "botvis:active-host-environment-id:v1";

function readInitialActiveHostId(): EnvironmentId | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(ACTIVE_HOST_STORAGE_KEY);
    if (!raw) return null;
    const trimmed = raw.trim();
    return trimmed.length > 0 ? (trimmed as EnvironmentId) : null;
  } catch {
    return null;
  }
}

export const activeHostEnvironmentIdAtom = Atom.make<EnvironmentId | null>(
  readInitialActiveHostId(),
).pipe(Atom.keepAlive, Atom.withLabel("web-active-host-environment-id"));

export function resolveActiveHostEnvironmentId(input: {
  readonly preferredHostId: EnvironmentId | null;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly entries: ReadonlyMap<EnvironmentId, Pick<ConnectionCatalogEntry, "enabled" | "target">>;
}): EnvironmentId | null {
  const { preferredHostId, primaryEnvironmentId, entries } = input;
  if (preferredHostId !== null) {
    const preferred = entries.get(preferredHostId);
    if (
      preferred !== undefined &&
      preferred.enabled &&
      !isDesktopLocalConnectionTarget(preferred.target)
    ) {
      return preferredHostId;
    }
  }
  if (primaryEnvironmentId !== null) {
    return primaryEnvironmentId;
  }
  for (const [environmentId, entry] of entries) {
    if (entry.enabled && !isDesktopLocalConnectionTarget(entry.target)) {
      return environmentId;
    }
  }
  return null;
}

export function isLocalHostEnvironment(input: {
  readonly environmentId: EnvironmentId;
  readonly localEnvironmentId: EnvironmentId | null;
  readonly target: ConnectionCatalogEntry["target"];
}): boolean {
  return (
    input.environmentId === input.localEnvironmentId ||
    input.target._tag === "PrimaryConnectionTarget" ||
    isDesktopLocalConnectionTarget(input.target)
  );
}

export function resolveActiveHostRemoteState(input: {
  readonly activeHostId: EnvironmentId | null;
  readonly localEnvironmentId: EnvironmentId | null;
  readonly entries: ReadonlyMap<EnvironmentId, Pick<ConnectionCatalogEntry, "enabled" | "target">>;
}): {
  readonly isRemoteHostActive: boolean;
  readonly hasRemoteHosts: boolean;
} {
  let hasRemoteHosts = false;
  for (const [environmentId, entry] of input.entries) {
    if (
      entry.enabled &&
      !isLocalHostEnvironment({
        environmentId,
        localEnvironmentId: input.localEnvironmentId,
        target: entry.target,
      })
    ) {
      hasRemoteHosts = true;
      break;
    }
  }
  if (input.activeHostId === null) {
    return { isRemoteHostActive: false, hasRemoteHosts };
  }
  const activeEntry = input.entries.get(input.activeHostId);
  if (!activeEntry || !activeEntry.enabled) {
    return { isRemoteHostActive: false, hasRemoteHosts };
  }
  const isRemoteHostActive = !isLocalHostEnvironment({
    environmentId: input.activeHostId,
    localEnvironmentId: input.localEnvironmentId,
    target: activeEntry.target,
  });
  return { isRemoteHostActive, hasRemoteHosts };
}

export const resolvedActiveHostEnvironmentIdAtom = Atom.make((get) =>
  resolveActiveHostEnvironmentId({
    preferredHostId: get(activeHostEnvironmentIdAtom),
    primaryEnvironmentId: get(primaryEnvironmentIdAtom),
    entries: get(environmentCatalog.catalogValueAtom).entries,
  }),
).pipe(Atom.withLabel("web-resolved-active-host-environment-id"));

export const isRemoteHostActiveAtom = Atom.make(
  (get) =>
    resolveActiveHostRemoteState({
      activeHostId: get(resolvedActiveHostEnvironmentIdAtom),
      localEnvironmentId: get(localEnvironmentIdAtom),
      entries: get(environmentCatalog.catalogValueAtom).entries,
    }).isRemoteHostActive,
).pipe(Atom.withLabel("web-is-remote-host-active"));

export const hasRemoteHostsAtom = Atom.make(
  (get) =>
    resolveActiveHostRemoteState({
      activeHostId: get(resolvedActiveHostEnvironmentIdAtom),
      localEnvironmentId: get(localEnvironmentIdAtom),
      entries: get(environmentCatalog.catalogValueAtom).entries,
    }).hasRemoteHosts,
).pipe(Atom.withLabel("web-has-remote-hosts"));

export function useActiveHostEnvironmentId(): EnvironmentId | null {
  return useAtomValue(activeHostEnvironmentIdAtom);
}

export function useResolvedActiveHostEnvironmentId(): EnvironmentId | null {
  return useAtomValue(resolvedActiveHostEnvironmentIdAtom);
}

export function useIsRemoteHostActive(): boolean {
  return useAtomValue(isRemoteHostActiveAtom);
}

export function useHasRemoteHosts(): boolean {
  return useAtomValue(hasRemoteHostsAtom);
}

export function readActiveHostEnvironmentId(): EnvironmentId | null {
  return appAtomRegistry.get(activeHostEnvironmentIdAtom);
}

export function readResolvedActiveHostEnvironmentId(): EnvironmentId | null {
  return appAtomRegistry.get(resolvedActiveHostEnvironmentIdAtom);
}

export function setActiveHostEnvironmentId(environmentId: EnvironmentId | null): void {
  appAtomRegistry.set(activeHostEnvironmentIdAtom, environmentId);
  if (typeof window === "undefined") return;
  try {
    if (environmentId === null) {
      window.localStorage.removeItem(ACTIVE_HOST_STORAGE_KEY);
    } else {
      window.localStorage.setItem(ACTIVE_HOST_STORAGE_KEY, environmentId);
    }
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}
