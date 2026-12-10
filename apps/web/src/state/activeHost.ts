import { useAtomValue } from "@effect/atom-react";
import type { ConnectionCatalogEntry } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { isDesktopLocalConnectionTarget } from "../connection/desktopLocal";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";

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

export const resolvedActiveHostEnvironmentIdAtom = Atom.make((get) =>
  resolveActiveHostEnvironmentId({
    preferredHostId: get(activeHostEnvironmentIdAtom),
    primaryEnvironmentId: get(primaryEnvironmentIdAtom),
    entries: get(environmentCatalog.catalogValueAtom).entries,
  }),
).pipe(Atom.withLabel("web-resolved-active-host-environment-id"));

export function useActiveHostEnvironmentId(): EnvironmentId | null {
  return useAtomValue(activeHostEnvironmentIdAtom);
}

export function useResolvedActiveHostEnvironmentId(): EnvironmentId | null {
  return useAtomValue(resolvedActiveHostEnvironmentIdAtom);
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
