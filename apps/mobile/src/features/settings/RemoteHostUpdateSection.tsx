import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  formatHostPlatformLabel,
  formatHostTransferStats,
  formatHostVersionLabel,
  shouldPollRemoteHostUpdate,
  type RemoteHostUpdateState,
} from "@t3tools/client-runtime/host-update";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Linking, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Progress } from "../../components/ui/Progress";
import { m } from "../../i18n/messages";
import { SettingsSection } from "./components/SettingsSection";
import {
  applyRemoteHostPendingOta,
  checkRemoteHostUpdate,
  downloadRemoteHostUpdate,
  fetchRemoteHostUpdateState,
  installRemoteHostUpdate,
  scheduleRemoteHostInstallWhenIdle,
} from "./remoteHostUpdateApi";

const POLL_INTERVAL_MS = 1200;

interface RemoteHostUpdateSectionProps {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly connected: boolean;
  readonly allowed: boolean;
  readonly managedOrganization?: string | null;
  readonly updatesDenial?: string | null;
  readonly supportUrl?: string | null;
  readonly renderLegacyFallback: () => ReactNode;
}

type SupportMode = "loading" | "supported" | "unsupported";

function getSelfInstallBlockedCopy(
  host: RemoteHostUpdateState | null,
  gt: ReturnType<typeof useGT>,
): string | null {
  if (!host || host.canSelfInstall) return null;
  switch (host.selfInstallUnavailableReason) {
    case "protected-install-dir":
      return gt(
        "This host is installed in a protected folder (such as Windows Program Files). You can pre-download updates remotely, then confirm installation on that machine.",
      );
    case "not-app-bundle":
    case "dev-build":
    case "not-appimage":
      return gt(
        "This host is running outside a self-updatable desktop package. Update it directly on that machine.",
      );
    default:
      return gt("Unattended remote installation is unavailable on this host.");
  }
}

function getRemoteHostStatusSummary(
  input: {
    readonly awaitingReconnect: {
      readonly kind: "shell" | "ota";
      readonly targetVersion: string;
    } | null;
    readonly connected: boolean;
    readonly host: RemoteHostUpdateState | null;
    readonly runningTasks: number;
  },
  gt: ReturnType<typeof useGT>,
): string {
  const { awaitingReconnect, connected, host, runningTasks } = input;
  if (awaitingReconnect && !connected) {
    return awaitingReconnect.kind === "ota"
      ? gt("Reloading host backend for OTA {version}…", {
          version: formatHostVersionLabel(awaitingReconnect.targetVersion),
        })
      : gt("Host is restarting to apply {version} and will reconnect shortly…", {
          version: formatHostVersionLabel(awaitingReconnect.targetVersion),
        });
  }
  const state = host?.state;
  if (!state) return gt("Connected desktop host");
  if (state.installing) {
    const pct = state.installPercent !== null ? ` (${Math.round(state.installPercent)}%)` : "";
    return gt("Installing desktop update on host{percent}…", { percent: pct });
  }
  switch (state.status) {
    case "checking":
      return gt("Checking host for desktop and OTA updates…");
    case "available":
      return state.availableVersion
        ? gt("Desktop update {version} is available (auto-restarts host).", {
            version: formatHostVersionLabel(state.availableVersion),
          })
        : gt("Desktop update available.");
    case "downloading":
      return state.availableVersion
        ? gt("Downloading {version} on host…", {
            version: formatHostVersionLabel(state.availableVersion),
          })
        : gt("Downloading update on host…");
    case "downloaded":
      if (state.installPendingIdle && state.downloadedVersion) {
        return runningTasks > 0
          ? gt("Waiting for {count} active task(s) to finish before installing {version}.", {
              count: runningTasks,
              version: formatHostVersionLabel(state.downloadedVersion),
            })
          : gt("Scheduled to install {version} automatically when host is idle.", {
              version: formatHostVersionLabel(state.downloadedVersion),
            });
      }
      return state.downloadedVersion
        ? gt("Desktop update {version} downloaded and ready to install.", {
            version: formatHostVersionLabel(state.downloadedVersion),
          })
        : gt("Desktop update downloaded and ready.");
    case "up-to-date":
      return gt("Host desktop app is up to date.");
    case "disabled":
      return state.message ?? gt("Automatic updates are disabled on this host.");
    case "error":
      return state.message ?? gt("Host update check failed.");
    default:
      return host?.otaEnabled
        ? gt("Supports lightweight OTA (seconds) and desktop shell self-updates.")
        : gt("Supports remote desktop shell self-updates.");
  }
}

function getRemoteHostOtaDescription(
  host: RemoteHostUpdateState | null,
  pendingOtaVersion: string | null,
  runningTasks: number,
  gt: ReturnType<typeof useGT>,
): string | null {
  const ota = host?.state.ota ?? null;
  if (!ota && !pendingOtaVersion) return null;
  const verLabel = formatHostVersionLabel(ota?.version || pendingOtaVersion);
  switch (ota?.phase) {
    case "checking":
      return gt("Checking lightweight Web/Server OTA…");
    case "downloading":
      return verLabel
        ? gt("Downloading lightweight OTA {version}…", { version: verLabel })
        : gt("Downloading lightweight OTA…");
    case "applying":
      return verLabel
        ? gt("Applying lightweight OTA {version} (restarts in seconds)…", { version: verLabel })
        : gt("Applying lightweight OTA…");
    case "waiting":
      return gt(
        "Lightweight OTA {version} is staged and waiting for {count} active task(s) to finish.",
        { version: verLabel, count: runningTasks },
      );
    case "error":
      return gt("Lightweight OTA check failed on host.");
    default:
      return pendingOtaVersion
        ? gt("Lightweight OTA {version} is ready to apply.", { version: verLabel })
        : null;
  }
}

export function RemoteHostUpdateSection({
  environmentId,
  environmentLabel,
  connected,
  allowed,
  managedOrganization,
  updatesDenial,
  supportUrl,
  renderLegacyFallback,
}: RemoteHostUpdateSectionProps) {
  const gt = useGT();
  const [support, setSupport] = useState<SupportMode>("loading");
  const [host, setHost] = useState<RemoteHostUpdateState | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [awaitingReconnect, setAwaitingReconnect] = useState<{
    readonly kind: "shell" | "ota";
    readonly targetVersion: string;
  } | null>(null);
  const actionInFlightRef = useRef(false);
  const wasConnectedRef = useRef(connected);
  const awaitingReconnectRef = useRef<{
    readonly kind: "shell" | "ota";
    readonly targetVersion: string;
  } | null>(null);

  const pollingActive =
    connected &&
    support === "supported" &&
    (shouldPollRemoteHostUpdate(host) || awaitingReconnect !== null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs with remote host gateway HTTP state on connect/reconnect and polls while updates are active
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
        const res = await fetchRemoteHostUpdateState(environmentId);
        if (cancelled) return;
        if (!res.supported) {
          setSupport("unsupported");
          setHost(null);
          return;
        }
        setSupport("supported");
        setHost(res.host);

        const pending = awaitingReconnectRef.current;
        if (pending) {
          const otaDoneInPlace =
            pending.kind === "ota" &&
            res.host.state.ota === null &&
            res.host.pendingOtaVersion === null;
          if (isReconnectCheck || otaDoneInPlace) {
            awaitingReconnectRef.current = null;
            setAwaitingReconnect(null);
            const doneVersion =
              pending.kind === "ota"
                ? (res.host.state.webOtaVersion ?? pending.targetVersion)
                : res.host.state.currentVersion;
            setNotice(
              pending.kind === "ota"
                ? gt("Lightweight OTA update {version} is now active on {host}.", {
                    version: formatHostVersionLabel(doneVersion),
                    host: environmentLabel,
                  })
                : gt("{host} reconnected after updating to {version}.", {
                    host: environmentLabel,
                    version: formatHostVersionLabel(doneVersion),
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

    const timer = setInterval(() => {
      void pollOnce(false);
    }, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [connected, environmentId, environmentLabel, gt, pollingActive]);

  const runAction = async (label: string, fn: () => Promise<void>) => {
    if (actionInFlightRef.current) return;
    actionInFlightRef.current = true;
    setBusyAction(label);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (err) {
      setError(
        err instanceof Error
          ? (errorDisplayMessage(err, m) ?? err.message)
          : gt("The action could not be completed. Try again."),
      );
    } finally {
      actionInFlightRef.current = false;
      setBusyAction(null);
    }
  };

  if (support === "unsupported") {
    return <>{renderLegacyFallback()}</>;
  }

  if (support === "loading" && !host && !awaitingReconnect) {
    return <>{renderLegacyFallback()}</>;
  }

  const controlsDisabled = !connected || !allowed || Boolean(updatesDenial) || busyAction !== null;
  const state = host?.state;
  const platformLabel = host ? formatHostPlatformLabel(host.platform, host.arch) : "";
  const versionDetail = state ? formatHostVersionLabel(state.currentVersion) : "";
  const webOtaLabel =
    state?.webOtaVersion && state.webOtaVersion !== state.currentVersion
      ? formatHostVersionLabel(state.webOtaVersion)
      : null;

  const ota = state?.ota ?? null;
  const pendingOtaVersion =
    host?.pendingOtaVersion ?? (ota?.phase === "waiting" ? ota.version : null);
  const runningTasks = host?.runningTasksCount ?? ota?.runningTasks ?? 0;

  const selfInstallBlockedCopy = getSelfInstallBlockedCopy(host, gt);

  const handleCheck = () => {
    if (controlsDisabled) return;
    void runAction("check", async () => {
      const res = await checkRemoteHostUpdate(environmentId);
      setHost(res.host);
      if (
        res.host.state.status === "up-to-date" &&
        !res.host.state.ota &&
        !res.host.pendingOtaVersion
      ) {
        setNotice(gt("{host} is already up to date.", { host: environmentLabel }));
      }
    });
  };

  const handleDownload = () => {
    if (controlsDisabled) return;
    void runAction("download", async () => {
      const res = await downloadRemoteHostUpdate(environmentId);
      setHost(res.host);
      if (!res.accepted && res.message) {
        setError(res.message);
      }
    });
  };

  const handleInstallNow = () => {
    const targetVersion = state?.downloadedVersion;
    if (controlsDisabled || !targetVersion || !host?.canSelfInstall) return;
    const warning =
      runningTasks > 0
        ? gt(
            "Install Botvis {version} on {host}? The desktop app will close and relaunch automatically, interrupting {count} running task(s). You can also choose “Install when idle”.",
            {
              version: formatHostVersionLabel(targetVersion),
              host: environmentLabel,
              count: runningTasks,
            },
          )
        : gt(
            "Install Botvis {version} on {host}? The desktop app will replace itself and relaunch automatically, then reconnect.",
            {
              version: formatHostVersionLabel(targetVersion),
              host: environmentLabel,
            },
          );
    Dialog.alert(gt("Install update on {host}?", { host: environmentLabel }), warning, [
      { text: gt("Cancel"), style: "cancel" },
      {
        text: gt("Install & restart"),
        onPress: () =>
          void runAction("install", async () => {
            const res = await installRemoteHostUpdate(environmentId, targetVersion);
            setHost(res.host);
            if (!res.accepted) {
              setError(res.message ?? gt("Could not start installation on host."));
              return;
            }
            const nextPending = { kind: "shell" as const, targetVersion };
            awaitingReconnectRef.current = nextPending;
            setAwaitingReconnect(nextPending);
          }),
      },
    ]);
  };

  const handleToggleIdleInstall = () => {
    if (controlsDisabled || !state || !host?.canSelfInstall) return;
    const nextScheduled = !state.installPendingIdle;
    void runAction("idle", async () => {
      const updated = await scheduleRemoteHostInstallWhenIdle(environmentId, nextScheduled);
      setHost(updated);
      setNotice(
        nextScheduled
          ? gt("Scheduled automatic installation on {host} once active tasks finish.", {
              host: environmentLabel,
            })
          : gt("Cancelled scheduled idle installation."),
      );
    });
  };

  const handleApplyPendingOta = () => {
    if (controlsDisabled || !pendingOtaVersion) return;
    const prompt =
      runningTasks > 0
        ? gt(
            "Apply lightweight OTA {version} on {host} now? The host backend will restart for a few seconds and interrupt {count} running task(s).",
            {
              version: formatHostVersionLabel(pendingOtaVersion),
              host: environmentLabel,
              count: runningTasks,
            },
          )
        : gt(
            "Apply lightweight OTA {version} on {host}? The host backend will reload in a few seconds and reconnect automatically.",
            {
              version: formatHostVersionLabel(pendingOtaVersion),
              host: environmentLabel,
            },
          );
    Dialog.alert(gt("Apply lightweight OTA?"), prompt, [
      { text: gt("Cancel"), style: "cancel" },
      {
        text: gt("Apply now"),
        onPress: () =>
          void runAction("apply-ota", async () => {
            const res = await applyRemoteHostPendingOta(environmentId, pendingOtaVersion);
            setHost(res.host);
            if (!res.accepted) {
              setError(res.message ?? gt("Could not apply pending OTA update."));
              return;
            }
            const nextPending = { kind: "ota" as const, targetVersion: pendingOtaVersion };
            awaitingReconnectRef.current = nextPending;
            setAwaitingReconnect(nextPending);
          }),
      },
    ]);
  };

  const statusSummary = getRemoteHostStatusSummary(
    { awaitingReconnect, connected, host, runningTasks },
    gt,
  );

  const transferStats =
    state?.status === "downloading"
      ? formatHostTransferStats({
          downloadedBytes: state.downloadedBytes,
          totalBytes: state.downloadTotalBytes,
          bytesPerSecond: state.downloadBytesPerSecond,
          percent: state.downloadPercent,
        })
      : "";

  const otaDescription = getRemoteHostOtaDescription(host, pendingOtaVersion, runningTasks, gt);

  const firstReleaseNote = state?.releaseNotes[0] ?? null;
  const showDownloadAction =
    !updatesDenial &&
    state &&
    !state.installing &&
    ((state.status === "available" && Boolean(state.availableVersion)) ||
      (state.status === "error" &&
        state.errorContext === "download" &&
        Boolean(state.availableVersion)));
  const showInstallActions =
    !updatesDenial &&
    state?.status === "downloaded" &&
    Boolean(state.downloadedVersion) &&
    !state.installing &&
    Boolean(host?.canSelfInstall);

  const progressFraction = state?.installing
    ? state.installPercent !== null
      ? state.installPercent / 100
      : undefined
    : state?.status === "downloading"
      ? state.downloadPercent !== null
        ? state.downloadPercent / 100
        : undefined
      : undefined;

  return (
    <SettingsSection title={gt("Host Client Updates")}>
      <ListRowLayout
        icon="desktopcomputer"
        label={environmentLabel}
        detail={versionDetail || undefined}
        description={[
          platformLabel,
          webOtaLabel ? gt("OTA {version}", { version: webOtaLabel }) : null,
          managedOrganization ? gt("Managed by {org}", { org: managedOrganization }) : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      />
      <View className="gap-2 px-4 pb-3">
        <Text className="text-sm text-foreground-muted">{statusSummary}</Text>
        {state?.status === "downloading" || state?.installing ? (
          <View className="gap-1">
            <Progress value={progressFraction} label={statusSummary} />
            {transferStats ? (
              <Text className="text-xs text-foreground-muted">{transferStats}</Text>
            ) : null}
          </View>
        ) : null}
        {otaDescription ? (
          <Text className="text-sm text-foreground-muted">{otaDescription}</Text>
        ) : null}
        {firstReleaseNote && firstReleaseNote.items.length > 0 && state?.status !== "up-to-date" ? (
          <View className="gap-1 rounded-xl bg-subtle/60 p-3">
            <Text className="text-xs font-t3-medium text-foreground">
              {gt("What's new in {version}", {
                version: formatHostVersionLabel(firstReleaseNote.version),
              })}
            </Text>
            {firstReleaseNote.items.slice(0, 3).map((item) => (
              <Text
                key={`${firstReleaseNote.version}-${item}`}
                className="text-xs text-foreground-muted"
              >
                • {item}
              </Text>
            ))}
          </View>
        ) : null}
        {selfInstallBlockedCopy &&
        (state?.status === "available" || state?.status === "downloaded") ? (
          <Text className="text-xs text-foreground-muted">{selfInstallBlockedCopy}</Text>
        ) : null}
        {updatesDenial ? (
          <Text className="text-sm text-foreground-muted">{updatesDenial}</Text>
        ) : null}
        {error ? (
          <Text selectable className="text-sm text-danger-foreground">
            {error}
          </Text>
        ) : null}
        {notice ? <Text className="text-sm text-foreground-muted">{notice}</Text> : null}
      </View>

      {supportUrl && managedOrganization ? (
        <ListActionRow
          icon="questionmark.bubble"
          label={gt("Get help from {organization}", { organization: managedOrganization })}
          onPress={() => void Linking.openURL(supportUrl).catch(() => undefined)}
        />
      ) : null}

      {pendingOtaVersion && !updatesDenial ? (
        <ListActionRow
          icon="bolt.circle"
          label={gt("Apply lightweight OTA ({version})", {
            version: formatHostVersionLabel(pendingOtaVersion),
          })}
          description={gt("Hot-swaps host web & server in seconds")}
          disabled={controlsDisabled || ota?.phase === "applying"}
          loading={busyAction === "apply-ota" || ota?.phase === "applying"}
          onPress={handleApplyPendingOta}
        />
      ) : null}

      {showDownloadAction && state.availableVersion ? (
        <ListActionRow
          icon="arrow.down.circle"
          label={gt("Download {version} to host", {
            version: formatHostVersionLabel(state.availableVersion),
          })}
          description={gt("Downloads in background on host without interrupting work")}
          disabled={controlsDisabled}
          loading={busyAction === "download"}
          onPress={handleDownload}
        />
      ) : null}

      {showInstallActions && state?.downloadedVersion ? (
        <>
          <ListActionRow
            icon="arrow.up.circle"
            label={gt("Install & restart host ({version})", {
              version: formatHostVersionLabel(state.downloadedVersion),
            })}
            description={
              runningTasks > 0
                ? gt("{count} task(s) currently running on host", { count: runningTasks })
                : gt("Replaces desktop app and reconnects automatically")
            }
            disabled={controlsDisabled}
            loading={busyAction === "install"}
            onPress={handleInstallNow}
          />
          <ListActionRow
            icon={state.installPendingIdle ? "xmark" : "clock"}
            label={
              state.installPendingIdle
                ? gt("Cancel scheduled idle install")
                : gt("Install automatically when idle")
            }
            description={
              state.installPendingIdle
                ? gt("Will install as soon as active tasks complete")
                : gt("Waits until all running tasks finish before restarting")
            }
            disabled={controlsDisabled}
            loading={busyAction === "idle"}
            onPress={handleToggleIdleInstall}
          />
        </>
      ) : null}

      {!updatesDenial ? (
        <ListActionRow
          icon="arrow.clockwise"
          label={gt("Check host for updates")}
          description={gt("Checks both lightweight OTA and desktop app releases")}
          disabled={
            controlsDisabled ||
            state?.status === "checking" ||
            state?.status === "downloading" ||
            Boolean(state?.installing)
          }
          loading={busyAction === "check" || state?.status === "checking"}
          onPress={handleCheck}
        />
      ) : null}
    </SettingsSection>
  );
}
