import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";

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

export function useActiveHostEnvironmentId(): EnvironmentId | null {
  return useAtomValue(activeHostEnvironmentIdAtom);
}

export function readActiveHostEnvironmentId(): EnvironmentId | null {
  return appAtomRegistry.get(activeHostEnvironmentIdAtom);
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
