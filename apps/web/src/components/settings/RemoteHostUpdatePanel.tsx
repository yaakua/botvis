import {
  formatHostPlatformLabel,
  formatHostTransferStats,
  formatHostVersionLabel,
  HOST_UPDATE_API_PATHS,
  parseRemoteHostUpdateActionResponse,
  parseRemoteHostUpdateCheckResponse,
  parseRemoteHostUpdateState,
  shouldPollRemoteHostUpdate,
  type RemoteHostUpdateState,
} from "@t3tools/client-runtime/host-update";
import { AuthEnvironmentMaintainScope, type EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  ArrowDownCircleIcon,
  ArrowUpCircleIcon,
  ClockIcon,
  RefreshCwIcon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { createEnvironmentFetch } from "../../state/environmentFetch";
import { useEnvironmentHttpBaseUrl } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";

const POLL_INTERVAL_MS = 1200;

function joinHostUpdateUrl(baseUrl: string | null, path: string): string {
  const cleanBase = baseUrl ? baseUrl.replace(/\/+$/u, "") : "";
  return `${cleanBase}${path}`;
}

interface PendingReconnectState {
  readonly kind: "shell" | "ota";
  readonly targetVersion: string;
}

export interface RemoteHostUpdateController {
  readonly support: "loading" | "supported" | "unsupported";
  readonly host: RemoteHostUpdateState | null;
  readonly busyAction: string | null;
  readonly error: string | null;
  readonly canMaintain: boolean;
  readonly awaitingReconnect: PendingReconnectState | null;
  readonly check: () => Promise<void>;
  readonly download: () => Promise<void>;
  readonly install: (expectedVersion?: string) => Promise<void>;
  readonly applyPendingOta: (expectedVersion?: string) => Promise<void>;
  readonly scheduleInstallWhenIdle: (scheduled: boolean) => Promise<void>;
}

async function fetchHostUpdateJson(
  environmentId: EnvironmentId,
  httpBaseUrl: string | null,
  method: "GET" | "POST",
  path: string,
  body?: Record<string, unknown>,
): Promise<{ readonly status: number; readonly data: unknown }> {
  const envFetch = createEnvironmentFetch(environmentId);
  const url = joinHostUpdateUrl(httpBaseUrl, path);
  const response = await envFetch(url, {
    method,
    headers: {
      Accept: "application/json",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }
  return { status: response.status, data };
}

export function useRemoteHostUpdate(
  environmentId: EnvironmentId,
  environmentLabel: string,
  connected: boolean,
): RemoteHostUpdateController {
  const gt = useGT();
  const httpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const canMaintain = useEnvironmentScope(environmentId, AuthEnvironmentMaintainScope);
  const [support, setSupport] = useState<"loading" | "supported" | "unsupported">("loading");
  const [host, setHost] = useState<RemoteHostUpdateState | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [awaitingReconnect, setAwaitingReconnect] = useState<PendingReconnectState | null>(null);
  const inFlightRef = useRef(false);
  const wasConnectedRef = useRef(connected);
  const awaitingReconnectRef = useRef<PendingReconnectState | null>(null);

  const pollingActive =
    connected &&
    support === "supported" &&
    (shouldPollRemoteHostUpdate(host) || awaitingReconnect !== null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs with remote host gateway HTTP state on connect/reconnect and while polling active updates
  useEffect(() => {
    if (!connected) {
      wasConnectedRef.current = false;
      return;
    }

    let cancelled = false;
    const reconnected = !wasConnectedRef.current;
    wasConnectedRef.current = true;

    const pollOnce = async (isReconnectCheck: boolean) => {
      try {
        const { status, data } = await fetchHostUpdateJson(
          environmentId,
          httpBaseUrl,
          "GET",
          HOST_UPDATE_API_PATHS.state,
        );
        if (cancelled) return;
        if (status === 404 || status === 501) {
          setSupport("unsupported");
          setHost(null);
          return;
        }
        if (status < 200 || status >= 300) {
          return;
        }
        const parsed = parseRemoteHostUpdateState(data);
        if (!parsed) {
          setSupport("unsupported");
          setHost(null);
          return;
        }
        setSupport("supported");
        setHost(parsed);

        const pending = awaitingReconnectRef.current;
        if (pending) {
          const otaDoneInPlace =
            pending.kind === "ota" &&
            parsed.state.ota === null &&
            parsed.pendingOtaVersion === null;
          if (isReconnectCheck || otaDoneInPlace) {
            awaitingReconnectRef.current = null;
            setAwaitingReconnect(null);
            const doneVersion =
              pending.kind === "ota"
                ? (parsed.state.webOtaVersion ?? pending.targetVersion)
                : parsed.state.currentVersion;
            toastManager.add(
              stackedThreadToast({
                type: "success",
                title: gt("Remote host updated"),
                description:
                  pending.kind === "ota"
                    ? gt("Lightweight OTA {version} is active on {host}.", {
                        version: formatHostVersionLabel(doneVersion),
                        host: environmentLabel,
                      })
                    : gt("{host} restarted and reconnected on {version}.", {
                        host: environmentLabel,
                        version: formatHostVersionLabel(doneVersion),
                      }),
              }),
            );
          }
        }
      } catch {
        // Ignore transient poll errors while host is restarting or offline.
      }
    };

    void pollOnce(reconnected);
    if (!pollingActive) {
      return () => {
        cancelled = true;
      };
    }

    const timer = window.setInterval(() => {
      void pollOnce(false);
    }, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [connected, environmentId, environmentLabel, gt, httpBaseUrl, pollingActive]);

  const runAction = async (actionName: string, fn: () => Promise<void>) => {
    if (inFlightRef.current || !connected || !canMaintain) return;
    inFlightRef.current = true;
    setBusyAction(actionName);
    setError(null);
    try {
      await fn();
    } catch (err) {
      const message = err instanceof Error ? err.message : gt("Remote host update action failed.");
      setError(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not update {host}", { host: environmentLabel }),
          description: message,
        }),
      );
    } finally {
      inFlightRef.current = false;
      setBusyAction(null);
    }
  };

  const check = () =>
    runAction("check", async () => {
      const { status, data } = await fetchHostUpdateJson(
        environmentId,
        httpBaseUrl,
        "POST",
        HOST_UPDATE_API_PATHS.check,
      );
      if (status < 200 || status >= 300) {
        throw new Error(extractResponseError(data, gt("Could not check host for updates.")));
      }
      const parsed = parseRemoteHostUpdateCheckResponse(data);
      if (!parsed) throw new Error(gt("The host returned an unexpected update status."));
      setSupport("supported");
      setHost(parsed.host);
      if (
        parsed.host.state.status === "up-to-date" &&
        !parsed.host.state.ota &&
        !parsed.host.pendingOtaVersion
      ) {
        toastManager.add(
          stackedThreadToast({
            type: "info",
            title: gt("{host} is up to date", { host: environmentLabel }),
            description: gt("Running {version}.", {
              version: formatHostVersionLabel(parsed.host.state.currentVersion),
            }),
          }),
        );
      }
    });

  const download = () =>
    runAction("download", async () => {
      const { status, data } = await fetchHostUpdateJson(
        environmentId,
        httpBaseUrl,
        "POST",
        HOST_UPDATE_API_PATHS.download,
      );
      if (status < 200 || status >= 300) {
        throw new Error(extractResponseError(data, gt("Could not start update download on host.")));
      }
      const parsed = parseRemoteHostUpdateActionResponse(data);
      if (!parsed) throw new Error(gt("The host returned an unexpected update status."));
      setHost(parsed.host);
      if (!parsed.accepted && parsed.message) {
        setError(parsed.message);
      }
    });

  const install = (expectedVersion?: string) =>
    runAction("install", async () => {
      const { status, data } = await fetchHostUpdateJson(
        environmentId,
        httpBaseUrl,
        "POST",
        HOST_UPDATE_API_PATHS.install,
        expectedVersion ? { expectedVersion } : {},
      );
      if (status < 200 || status >= 300) {
        throw new Error(extractResponseError(data, gt("Could not install update on host.")));
      }
      const parsed = parseRemoteHostUpdateActionResponse(data);
      if (!parsed) throw new Error(gt("The host returned an unexpected update status."));
      setHost(parsed.host);
      if (!parsed.accepted) {
        setError(parsed.message ?? gt("Could not start installation on host."));
        return;
      }
      const targetVersion =
        expectedVersion ?? parsed.host.state.downloadedVersion ?? parsed.host.state.currentVersion;
      const nextPending: PendingReconnectState = { kind: "shell", targetVersion };
      awaitingReconnectRef.current = nextPending;
      setAwaitingReconnect(nextPending);
    });

  const applyPendingOta = (expectedVersion?: string) =>
    runAction("apply-ota", async () => {
      const { status, data } = await fetchHostUpdateJson(
        environmentId,
        httpBaseUrl,
        "POST",
        HOST_UPDATE_API_PATHS.applyOta,
        expectedVersion ? { expectedVersion } : {},
      );
      if (status < 200 || status >= 300) {
        throw new Error(extractResponseError(data, gt("Could not apply pending OTA on host.")));
      }
      const parsed = parseRemoteHostUpdateActionResponse(data);
      if (!parsed) throw new Error(gt("The host returned an unexpected update status."));
      setHost(parsed.host);
      if (!parsed.accepted) {
        setError(parsed.message ?? gt("Could not apply pending OTA on host."));
        return;
      }
      const targetVersion =
        expectedVersion ?? parsed.host.pendingOtaVersion ?? parsed.host.state.currentVersion;
      const nextPending: PendingReconnectState = { kind: "ota", targetVersion };
      awaitingReconnectRef.current = nextPending;
      setAwaitingReconnect(nextPending);
    });

  const scheduleInstallWhenIdle = (scheduled: boolean) =>
    runAction("idle", async () => {
      const { status, data } = await fetchHostUpdateJson(
        environmentId,
        httpBaseUrl,
        "POST",
        HOST_UPDATE_API_PATHS.scheduleIdle,
        { scheduled },
      );
      if (status < 200 || status >= 300) {
        throw new Error(extractResponseError(data, gt("Could not update idle install schedule.")));
      }
      const parsed = parseRemoteHostUpdateState(data);
      if (!parsed) throw new Error(gt("The host returned an unexpected update status."));
      setHost(parsed);
    });

  return {
    support,
    host,
    busyAction,
    error,
    canMaintain,
    awaitingReconnect,
    check,
    download,
    install,
    applyPendingOta,
    scheduleInstallWhenIdle,
  };
}

function extractResponseError(data: unknown, fallback: string): string {
  if (data && typeof data === "object") {
    const rec = data as Record<string, unknown>;
    if (typeof rec.error === "string" && rec.error.trim().length > 0) return rec.error.trim();
    if (typeof rec.message === "string" && rec.message.trim().length > 0) return rec.message.trim();
  }
  return fallback;
}

export function describeRemoteHostUpdateStatus(
  controller: Pick<RemoteHostUpdateController, "host" | "awaitingReconnect">,
  connected: boolean,
  gt: ReturnType<typeof useGT>,
): string {
  const { host, awaitingReconnect } = controller;
  if (awaitingReconnect && !connected) {
    return awaitingReconnect.kind === "ota"
      ? gt("Reloading remote host backend for lightweight OTA {version}…", {
          version: formatHostVersionLabel(awaitingReconnect.targetVersion),
        })
      : gt("Remote host is restarting to apply {version} and will reconnect shortly…", {
          version: formatHostVersionLabel(awaitingReconnect.targetVersion),
        });
  }
  if (!host) return gt("Connected remote desktop host.");
  const { state } = host;
  if (state.installing) {
    const pct = state.installPercent !== null ? ` (${Math.round(state.installPercent)}%)` : "";
    return gt("Installing desktop update on host{percent}…", { percent: pct });
  }
  if (state.ota?.phase === "applying") {
    return gt("Applying lightweight OTA {version} on host (restarts in seconds)…", {
      version: formatHostVersionLabel(state.ota.version),
    });
  }
  if (state.ota?.phase === "downloading") {
    return gt("Downloading lightweight OTA {version} on host…", {
      version: formatHostVersionLabel(state.ota.version),
    });
  }
  if (state.ota?.phase === "waiting" || host.pendingOtaVersion) {
    const ver = formatHostVersionLabel(state.ota?.version || host.pendingOtaVersion);
    return gt("Lightweight OTA {version} is staged and waiting for {count} active task(s).", {
      version: ver,
      count: host.runningTasksCount,
    });
  }
  switch (state.status) {
    case "checking":
      return gt("Checking remote host for OTA and desktop updates…");
    case "available":
      return state.availableVersion
        ? gt("Desktop update {version} is available on this host.", {
            version: formatHostVersionLabel(state.availableVersion),
          })
        : gt("Desktop update available on this host.");
    case "downloading": {
      const stats = formatHostTransferStats({
        downloadedBytes: state.downloadedBytes,
        totalBytes: state.downloadTotalBytes,
        bytesPerSecond: state.downloadBytesPerSecond,
        percent: state.downloadPercent,
      });
      return stats
        ? gt("Downloading {version} on host · {stats}", {
            version: formatHostVersionLabel(state.availableVersion),
            stats,
          })
        : gt("Downloading update on host…");
    }
    case "downloaded":
      if (state.installPendingIdle && state.downloadedVersion) {
        return host.runningTasksCount > 0
          ? gt("Scheduled to install {version} once {count} running task(s) finish.", {
              version: formatHostVersionLabel(state.downloadedVersion),
              count: host.runningTasksCount,
            })
          : gt("Scheduled to install {version} automatically when host is idle.", {
              version: formatHostVersionLabel(state.downloadedVersion),
            });
      }
      if (!host.canSelfInstall && state.downloadedVersion) {
        return gt(
          "{version} downloaded on host. Local administrator approval is required on that machine to finish installation.",
          { version: formatHostVersionLabel(state.downloadedVersion) },
        );
      }
      return state.downloadedVersion
        ? gt("Desktop update {version} downloaded and ready to install.", {
            version: formatHostVersionLabel(state.downloadedVersion),
          })
        : gt("Desktop update downloaded and ready.");
    case "up-to-date":
      return gt("Remote host is up to date.");
    case "disabled":
      return state.message ?? gt("Automatic updates are disabled on this host.");
    case "error":
      return state.message ?? gt("Remote host update check failed.");
    default:
      return host.otaEnabled
        ? gt("Supports lightweight OTA and remote desktop self-updates.")
        : gt("Supports remote desktop self-updates.");
  }
}

export function RemoteHostUpdateControls({
  controller,
  connected,
  compact = false,
}: {
  readonly controller: RemoteHostUpdateController;
  readonly connected: boolean;
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const { host, busyAction, canMaintain } = controller;
  if (!host) return null;
  const { state } = host;
  const disabled = !connected || !canMaintain || busyAction !== null;
  const pendingOtaVer =
    host.pendingOtaVersion ?? (state.ota?.phase === "waiting" ? state.ota.version : null);
  const showDownload =
    !state.installing &&
    ((state.status === "available" && Boolean(state.availableVersion)) ||
      (state.status === "error" &&
        state.errorContext === "download" &&
        Boolean(state.availableVersion)));
  const showInstall =
    state.status === "downloaded" &&
    Boolean(state.downloadedVersion) &&
    !state.installing &&
    host.canSelfInstall;
  const isCheckingOrBusy =
    busyAction !== null ||
    state.status === "checking" ||
    state.status === "downloading" ||
    state.installing ||
    state.ota?.phase === "applying";

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {pendingOtaVer ? (
        <Button
          size={compact ? "xs" : "sm"}
          variant="default"
          disabled={disabled || state.ota?.phase === "applying"}
          onClick={() => void controller.applyPendingOta(pendingOtaVer)}
        >
          {busyAction === "apply-ota" || state.ota?.phase === "applying" ? (
            <Spinner className="size-3.5" />
          ) : (
            <ZapIcon className="size-3.5" />
          )}
          {gt("Apply OTA {version}", { version: formatHostVersionLabel(pendingOtaVer) })}
        </Button>
      ) : null}

      {showDownload && state.availableVersion ? (
        <Button
          size={compact ? "xs" : "sm"}
          variant="default"
          disabled={disabled}
          onClick={() => void controller.download()}
        >
          {busyAction === "download" ? (
            <Spinner className="size-3.5" />
          ) : (
            <ArrowDownCircleIcon className="size-3.5" />
          )}
          {gt("Download {version}", { version: formatHostVersionLabel(state.availableVersion) })}
        </Button>
      ) : null}

      {showInstall && state.downloadedVersion ? (
        <>
          <Button
            size={compact ? "xs" : "sm"}
            variant="default"
            disabled={disabled}
            onClick={() => void controller.install(state.downloadedVersion ?? undefined)}
          >
            {busyAction === "install" ? (
              <Spinner className="size-3.5" />
            ) : (
              <ArrowUpCircleIcon className="size-3.5" />
            )}
            {gt("Install & restart")}
          </Button>
          <Button
            size={compact ? "xs" : "sm"}
            variant="outline"
            disabled={disabled}
            onClick={() => void controller.scheduleInstallWhenIdle(!state.installPendingIdle)}
          >
            {state.installPendingIdle ? (
              <XIcon className="size-3.5" />
            ) : (
              <ClockIcon className="size-3.5" />
            )}
            {state.installPendingIdle ? gt("Cancel idle install") : gt("Install when idle")}
          </Button>
        </>
      ) : null}

      <Button
        size={compact ? "xs" : "sm"}
        variant="outline"
        disabled={disabled || isCheckingOrBusy}
        onClick={() => void controller.check()}
      >
        {busyAction === "check" || state.status === "checking" ? (
          <Spinner className="size-3.5" />
        ) : (
          <RefreshCwIcon className="size-3.5" />
        )}
        {gt("Check for updates")}
      </Button>
    </div>
  );
}

export function RemoteHostUpdatePanel({
  environmentId,
  environmentLabel,
  connected,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly connected: boolean;
}) {
  const gt = useGT();
  const controller = useRemoteHostUpdate(environmentId, environmentLabel, connected);
  const { host, support, error } = controller;

  if (support === "loading" && !host) {
    return (
      <div className="mt-2 flex items-center gap-2 border-t border-border/50 pt-2.5 text-xs text-muted-foreground">
        <Spinner className="size-3.5" />
        <span>
          <T>Checking remote host updater…</T>
        </span>
      </div>
    );
  }

  if (support === "unsupported" || !host) {
    return (
      <div className="mt-2 border-t border-border/50 pt-2.5 text-xs text-muted-foreground">
        <T>
          This remote host does not expose the Botvis desktop updater API yet. Update it on that
          machine to enable one-click remote updates.
        </T>
      </div>
    );
  }

  const platformLabel = formatHostPlatformLabel(host.platform, host.arch);
  const webOtaLabel =
    host.state.webOtaVersion && host.state.webOtaVersion !== host.state.currentVersion
      ? formatHostVersionLabel(host.state.webOtaVersion)
      : null;
  const description = describeRemoteHostUpdateStatus(controller, connected, gt);
  const percent = host.state.installing
    ? host.state.installPercent
    : host.state.status === "downloading"
      ? host.state.downloadPercent
      : null;

  return (
    <div className="mt-2 flex flex-col gap-2 border-t border-border/50 pt-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="font-medium text-foreground">
            {formatHostVersionLabel(host.state.currentVersion)}
          </span>
          {platformLabel ? <span className="text-muted-foreground">{platformLabel}</span> : null}
          {webOtaLabel ? (
            <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
              {gt("OTA {version}", { version: webOtaLabel })}
            </span>
          ) : null}
        </div>
        <RemoteHostUpdateControls controller={controller} connected={connected} compact />
      </div>
      <p className="text-xs text-muted-foreground">{description}</p>
      {percent !== null ? (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div
            className="h-full bg-primary transition-all duration-200"
            style={{ width: `${Math.max(2, Math.min(100, Math.round(percent)))}%` }}
          />
        </div>
      ) : null}
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}
