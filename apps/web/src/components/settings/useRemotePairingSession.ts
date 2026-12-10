import {
  AuthAccessWriteScope,
  AuthStandardClientScopes,
  type EnvironmentId,
} from "@t3tools/contracts";
import { plainErrorSentence } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useEffect, useRef, useState } from "react";

import { authEnvironment } from "~/state/auth";
import { readEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildFallbackPhonePairingResult } from "../sidebar/SidebarHostSwitcher.logic";
import {
  parseRemotePairingResult,
  parseRemoteRelayStatus,
  resolveRelayApiUrl,
  type RemotePairingResult,
  type RemoteRelayStatus,
} from "./RemoteRelayCard.logic";

export interface UseRemotePairingSessionOptions {
  readonly active: boolean;
  readonly httpBaseUrl: string | null;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly unavailableErrorMessage: string;
  readonly fallbackErrorAction: string;
}

export interface RemotePairingSessionState {
  readonly pairing: RemotePairingResult | null;
  readonly relayStatus: RemoteRelayStatus | null;
  readonly isLoading: boolean;
  readonly errorMessage: string | null;
  readonly refresh: () => void;
}

export function useRemotePairingSession({
  active,
  httpBaseUrl,
  primaryEnvironmentId,
  unavailableErrorMessage,
  fallbackErrorAction,
}: UseRemotePairingSessionOptions): RemotePairingSessionState {
  const createPairingCredential = useAtomCommand(authEnvironment.createPairingCredential, {
    reportFailure: false,
  });

  const [pairing, setPairing] = useState<RemotePairingResult | null>(null);
  const [relayStatus, setRelayStatus] = useState<RemoteRelayStatus | null>(null);
  const [settledKey, setSettledKey] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const requestSeqRef = useRef(0);

  const requestKey = `${httpBaseUrl ?? ""}|${primaryEnvironmentId ?? ""}|${refreshTick}`;
  const isLoading = active && settledKey !== requestKey;

  const refresh = () => {
    setErrorMessage(null);
    setRefreshTick((tick) => tick + 1);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches pairing link and relay status while active and aborts on unmount/deactivate
  useEffect(() => {
    if (!active) {
      requestSeqRef.current += 1;
      return;
    }

    const seq = ++requestSeqRef.current;
    const abortController = new AbortController();

    void (async () => {
      // Fetch relay status in parallel for display badge (best-effort).
      void fetch(resolveRelayApiUrl(httpBaseUrl, "/api/botvis/v1/remote/status"), {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: abortController.signal,
      })
        .then(async (res) => {
          if (!res.ok) return null;
          const data: unknown = await res.json();
          return parseRemoteRelayStatus(data);
        })
        .then((parsed) => {
          if (requestSeqRef.current === seq) {
            setRelayStatus(parsed);
          }
        })
        .catch(() => {
          if (requestSeqRef.current === seq) {
            setRelayStatus(null);
          }
        });

      // 1. Primary path: Go Wails desktop gateway public-relay pairing endpoint.
      let gatewayUnavailable = false;
      try {
        const response = await fetch(
          resolveRelayApiUrl(httpBaseUrl, "/api/botvis/v1/remote/pairing/create"),
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify({}),
            signal: abortController.signal,
          },
        );
        if (response.ok) {
          const data: unknown = await response.json();
          const parsed = parseRemotePairingResult(data);
          if (parsed) {
            if (requestSeqRef.current === seq) {
              setPairing(parsed);
              setErrorMessage(null);
              setSettledKey(requestKey);
            }
            return;
          }
        }
        gatewayUnavailable = true;
      } catch {
        if (abortController.signal.aborted) return;
        gatewayUnavailable = true;
      }

      // 2. Fallback path: Node server direct pairing credential (e.g. pure web/dev mode).
      if (
        gatewayUnavailable &&
        primaryEnvironmentId !== null &&
        readEnvironmentScope(primaryEnvironmentId, AuthAccessWriteScope)
      ) {
        const result = await createPairingCredential({
          environmentId: primaryEnvironmentId,
          input: { scopes: AuthStandardClientScopes },
        });
        if (requestSeqRef.current !== seq) return;
        if (result._tag === "Success") {
          const fallbackBase =
            httpBaseUrl?.trim() || (typeof window !== "undefined" ? window.location.origin : null);
          setPairing(
            buildFallbackPhonePairingResult({
              credential: result.value.credential,
              expiresAt: result.value.expiresAt ? String(result.value.expiresAt) : null,
              baseUrl: fallbackBase,
            }),
          );
          setErrorMessage(null);
          setSettledKey(requestKey);
          return;
        }
        if (!isAtomCommandInterrupted(result)) {
          const err = squashAtomCommandFailure(result);
          setErrorMessage(plainErrorSentence(err, fallbackErrorAction));
          setSettledKey(requestKey);
          return;
        }
      }

      if (requestSeqRef.current === seq) {
        setErrorMessage(unavailableErrorMessage);
        setSettledKey(requestKey);
      }
    })();

    return () => {
      abortController.abort();
    };
  }, [
    active,
    createPairingCredential,
    fallbackErrorAction,
    httpBaseUrl,
    primaryEnvironmentId,
    requestKey,
    unavailableErrorMessage,
  ]);

  return {
    pairing,
    relayStatus,
    isLoading,
    errorMessage,
    refresh,
  };
}
