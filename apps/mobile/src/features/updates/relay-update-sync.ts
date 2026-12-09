import { connectionCatalogDisplayUrl } from "@t3tools/client-runtime/connection";

import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { DEFAULT_CLIENT_RELAY_NODES } from "../connection/relayNodes";
import {
  applyRelayUpdateUrlOverride,
  extractRelayOriginFromEnvironmentUrl,
} from "./app-updates";

const KNOWN_RELAY_ORIGINS = DEFAULT_CLIENT_RELAY_NODES.map((node) => node.url);

function resolveActiveRelayOrigin(): string | null {
  const presentations = [...appAtomRegistry.get(environmentPresentations.presentationsAtom).values()];

  // Prefer currently connected relay environments, then any saved relay environment.
  let fallbackOrigin: string | null = null;
  for (const presentation of presentations) {
    const displayUrl = connectionCatalogDisplayUrl(presentation.entry);
    const origin = extractRelayOriginFromEnvironmentUrl(displayUrl, KNOWN_RELAY_ORIGINS);
    if (!origin) continue;
    if (presentation.connection.phase === "connected") {
      return origin;
    }
    fallbackOrigin ??= origin;
  }
  return fallbackOrigin;
}

/**
 * Keeps `expo-updates` pointed at whichever Botvis Relay node the user is
 * currently connected to (CN, HK, Global, or local dev relay).
 */
export function installRelayUpdateUrlSync(): () => void {
  const sync = () => {
    const relayOrigin = resolveActiveRelayOrigin();
    if (relayOrigin) {
      applyRelayUpdateUrlOverride(relayOrigin);
    }
  };

  return appAtomRegistry.subscribe(environmentPresentations.presentationsAtom, sync, {
    immediate: true,
  });
}
