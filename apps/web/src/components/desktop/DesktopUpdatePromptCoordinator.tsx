import { useGT, useLocale, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useHasRemoteHosts, useIsRemoteHostActive } from "../../state/activeHost";
import { useDesktopUpdateState } from "../../state/desktopUpdate";
import { useVisibleThreadShells } from "../../state/entities";
import {
  formatDesktopUpdateInstallDetail,
  desktopOTA,
  describeDesktopOTA,
  desktopOTATaskCount,
  getDesktopUpdateInstallConfirmationMessage,
  getDesktopUpdateManualDownloadUrl,
  getDesktopUpdateReleaseUrl,
  isDesktopUpdateManualOnly,
  normalizeDesktopUpdateProgressPercent,
  shouldShowDesktopUpdateManualDownload,
} from "../desktopUpdate.logic";
import {
  ManualDownloadLink,
  confirmDesktopOTA,
  openDesktopUpdateManualDownload,
  ReleaseNotesLink,
} from "../desktopUpdate.toast";
import { ensureLocalApi } from "../../localApi";
import { resolveLocalClientLabel } from "../sidebar/sidebarVersionBadge.logic";
import { downloadAndInstallLocalUpdate, installLocalUpdate } from "../sidebar/SidebarUpdatePill";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  readUpdatePromptSnooze,
  resolveDesktopUpdatePrompt,
  shouldReportUserActivity,
  UPDATE_NOTICE_VISIBLE_MS,
  writeUpdatePromptSnooze,
} from "./desktopUpdatePrompt.logic";

type UpdateToastKind = "ota" | "installing" | "install" | "download" | "download-failed";

interface ActiveUpdateToast {
  readonly toastId: ReturnType<typeof toastManager.add>;
  readonly kind: UpdateToastKind;
  readonly version: string | null;
  readonly progressKey?: string;
}

const SCHEDULED_TOAST_VISIBLE_MS = 5_000;

function closeActiveToast(activeToastRef: { current: ActiveUpdateToast | null }) {
  const active = activeToastRef.current;
  if (!active) return;
  toastManager.close(active.toastId);
  activeToastRef.current = null;
}

export function DesktopUpdatePromptCoordinator() {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const state = useDesktopUpdateState();
  const threads = useVisibleThreadShells(true);
  const isRemoteHostActive = useIsRemoteHostActive();
  const hasRemoteHosts = useHasRemoteHosts();
  const showClientDistinction = isRemoteHostActive || hasRemoteHosts;
  const localClientLabel = resolveLocalClientLabel(
    {
      hasDesktopBridge: typeof window !== "undefined" && Boolean(window.desktopBridge),
      platform: typeof navigator === "undefined" ? undefined : navigator.platform,
      userAgent: typeof navigator === "undefined" ? undefined : navigator.userAgent,
    },
    messages,
  );
  const [localInstallingVersion, setLocalInstallingVersion] = useState<string | null>(null);
  const lastActivityReportedRef = useRef<number | null>(null);
  const activeToastRef = useRef<ActiveUpdateToast | null>(null);
  const notifiedKeysRef = useRef(new Set<string>());
  const dismissedInstallingKeyRef = useRef<string | null>(null);
  const busyActionRef = useRef(false);

  const runningTaskCount = threads.filter((thread) => {
    const runtimeStatus = thread.runtime?.status;
    return (
      runtimeStatus === "preparing" ||
      runtimeStatus === "queued" ||
      runtimeStatus === "starting" ||
      runtimeStatus === "running" ||
      runtimeStatus === "waiting"
    );
  }).length;

  // Report throttled pointer/keyboard activity so the desktop updater knows when the user is idle.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to DOM interaction events to forward throttled idle heartbeats to desktop IPC
  useEffect(() => {
    const reportActivity = window.desktopBridge?.reportUserActivity;
    if (!reportActivity) return;

    const handleActivity = () => {
      const nowMs = Date.now();
      if (!shouldReportUserActivity(lastActivityReportedRef.current, nowMs)) return;
      lastActivityReportedRef.current = nowMs;
      void reportActivity().catch(() => undefined);
    };

    window.addEventListener("pointerdown", handleActivity, { passive: true });
    window.addEventListener("keydown", handleActivity, { passive: true });
    window.addEventListener("wheel", handleActivity, { passive: true });
    window.addEventListener("focus", handleActivity);
    return () => {
      window.removeEventListener("pointerdown", handleActivity);
      window.removeEventListener("keydown", handleActivity);
      window.removeEventListener("wheel", handleActivity);
      window.removeEventListener("focus", handleActivity);
    };
  }, []);

  const handleUpdateNow = useEffectEvent((version: string) => {
    const bridge = window.desktopBridge;
    if (!bridge || busyActionRef.current) return;
    busyActionRef.current = true;
    dismissedInstallingKeyRef.current = null;
    setLocalInstallingVersion(version);
    void installLocalUpdate(bridge, undefined, version).finally(() => {
      busyActionRef.current = false;
      setLocalInstallingVersion(null);
    });
  });

  const handleInstallWhenIdle = useEffectEvent((version: string) => {
    const bridge = window.desktopBridge;
    if (!bridge?.scheduleInstallWhenIdle || busyActionRef.current) return;
    busyActionRef.current = true;
    closeActiveToast(activeToastRef);
    void bridge
      .scheduleInstallWhenIdle(true)
      .then(() => {
        toastManager.add(
          stackedThreadToast({
            type: "info",
            title: gt("Update scheduled"),
            description: gt(
              "Botvis {version} will install automatically once running tasks finish.",
              { version },
            ),
            timeout: 0,
            data: {
              dismissAfterVisibleMs: SCHEDULED_TOAST_VISIBLE_MS,
              hideCopyButton: true,
            },
          }),
        );
      })
      .finally(() => {
        busyActionRef.current = false;
      });
  });

  const handleDownloadNow = useEffectEvent(() => {
    const bridge = window.desktopBridge;
    if (!bridge || busyActionRef.current) return;
    busyActionRef.current = true;
    closeActiveToast(activeToastRef);
    void downloadAndInstallLocalUpdate(bridge, {
      confirmBeforeInstall: async (downloadedState) => {
        if (runningTaskCount <= 0) return true;
        try {
          return await ensureLocalApi().dialogs.confirm(
            getDesktopUpdateInstallConfirmationMessage(downloadedState),
          );
        } catch {
          return false;
        }
      },
    }).finally(() => {
      busyActionRef.current = false;
    });
  });

  const syncUpdateToast = useEffectEvent(
    (currentState: typeof state, installingVersion: string | null) => {
      const effectiveState =
        currentState && installingVersion !== null
          ? {
              ...currentState,
              installing: true,
              downloadedVersion: currentState.downloadedVersion ?? installingVersion,
            }
          : currentState;

      const ota = desktopOTA(effectiveState);
      if (ota?.phase === "waiting" || ota?.phase === "error") {
        const key = "ota:" + ota.phase + ":" + ota.version;
        const active = activeToastRef.current;
        const description =
          ota.phase === "waiting" ? desktopOTATaskCount(ota.runningTasks, messages) : undefined;
        if (active?.progressKey === key) {
          toastManager.update(active.toastId, { description });
          return;
        }
        closeActiveToast(activeToastRef);
        if (notifiedKeysRef.current.has(key)) return;
        notifiedKeysRef.current.add(key);
        const toastId = toastManager.add(
          stackedThreadToast({
            type: ota.phase === "waiting" ? "info" : "warning",
            title: describeDesktopOTA(ota, messages),
            description,
            timeout: 0,
            actionProps: {
              children: ota.phase === "waiting" ? gt("Update now") : gt("Retry"),
              onClick: () => {
                closeActiveToast(activeToastRef);
                if (ota.phase === "waiting") void confirmDesktopOTA(ota.version);
                else
                  void window.desktopBridge
                    ?.checkForUpdate()
                    .catch(() =>
                      toastManager.add({ type: "error", title: gt("Could not check for updates") }),
                    );
              },
            },
            data: {
              dismissAfterVisibleMs: UPDATE_NOTICE_VISIBLE_MS,
              hideCopyButton: true,
              onClose: () => {
                if (activeToastRef.current?.toastId === toastId) activeToastRef.current = null;
              },
            },
          }),
        );
        activeToastRef.current = { toastId, kind: "ota", version: ota.version, progressKey: key };
        return;
      }

      const rawTarget = resolveDesktopUpdatePrompt({
        state: effectiveState,
        snooze: null,
        nowMs: Date.now(),
      });

      if (!rawTarget || !effectiveState) {
        dismissedInstallingKeyRef.current = null;
        closeActiveToast(activeToastRef);
        return;
      }

      if (rawTarget.mode === "installing") {
        const installingKey = `installing:${rawTarget.version ?? ""}`;
        if (dismissedInstallingKeyRef.current === installingKey) {
          return;
        }
        const installPercent = normalizeDesktopUpdateProgressPercent(effectiveState.installPercent);
        const installDetail = formatDesktopUpdateInstallDetail(effectiveState, messages);
        const progressKey = `${effectiveState.installPhase ?? ""}:${installPercent ?? ""}`;
        const descriptionNode = (
          <span className="flex w-full flex-col gap-1.5">
            <span>
              {rawTarget.version
                ? gt("Installing update {version}… Botvis will restart automatically.", {
                    version: rawTarget.version,
                  })
                : gt("Installing update… Botvis will restart automatically.")}
            </span>
            <span className="flex w-full flex-col gap-1">
              <span
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={installPercent ?? undefined}
                className="block h-1.5 w-full overflow-hidden rounded-full bg-foreground/12"
              >
                <span
                  className={
                    installPercent !== null
                      ? "block h-full rounded-full bg-primary transition-[width] duration-200 ease-out motion-reduce:transition-none"
                      : "block h-full w-1/3 animate-pulse rounded-full bg-primary/80"
                  }
                  style={installPercent !== null ? { width: `${installPercent}%` } : undefined}
                />
              </span>
              {installDetail ? (
                <span className="text-xs text-muted-foreground tabular-nums">{installDetail}</span>
              ) : null}
            </span>
          </span>
        );

        const active = activeToastRef.current;
        if (active?.kind === "installing" && active.version === rawTarget.version) {
          if (active.progressKey === progressKey) {
            return;
          }
          toastManager.update(active.toastId, {
            description: descriptionNode,
          });
          activeToastRef.current = {
            ...active,
            progressKey,
          };
          return;
        }
        closeActiveToast(activeToastRef);
        const toastId = toastManager.add(
          stackedThreadToast({
            type: "loading",
            title: gt("Updating…"),
            description: descriptionNode,
            timeout: 0,
            data: {
              hideCopyButton: true,
              onClose: () => {
                dismissedInstallingKeyRef.current = installingKey;
                if (activeToastRef.current?.toastId === toastId) {
                  activeToastRef.current = null;
                }
              },
            },
          }),
        );
        activeToastRef.current = {
          toastId,
          kind: "installing",
          version: rawTarget.version,
          progressKey,
        };
        return;
      }

      dismissedInstallingKeyRef.current = null;

      const kind: UpdateToastKind =
        rawTarget.mode === "install"
          ? "install"
          : rawTarget.failedDownload
            ? "download-failed"
            : "download";
      const noticeKey = `${kind}:${rawTarget.version}`;

      if (notifiedKeysRef.current.has(noticeKey)) {
        const active = activeToastRef.current;
        if (active && (active.kind !== kind || active.version !== rawTarget.version)) {
          closeActiveToast(activeToastRef);
        }
        return;
      }

      const snoozedTarget = resolveDesktopUpdatePrompt({
        state: effectiveState,
        snooze: readUpdatePromptSnooze(),
        nowMs: Date.now(),
      });
      if (!snoozedTarget) {
        return;
      }

      closeActiveToast(activeToastRef);
      notifiedKeysRef.current.add(noticeKey);
      writeUpdatePromptSnooze(rawTarget.version);

      const bridge = window.desktopBridge;
      const releaseUrl = getDesktopUpdateReleaseUrl(rawTarget.version, locale);
      const manualDownloadUrl = getDesktopUpdateManualDownloadUrl(effectiveState);
      const releaseLink =
        bridge && releaseUrl ? <ReleaseNotesLink releaseUrl={releaseUrl} shell={bridge} /> : null;
      const manualDownloadLink = bridge ? (
        <ManualDownloadLink downloadUrl={manualDownloadUrl} shell={bridge} />
      ) : null;

      if (rawTarget.mode === "install") {
        const canScheduleIdle =
          runningTaskCount > 0 && typeof bridge?.scheduleInstallWhenIdle === "function";
        const descriptionText =
          effectiveState.autoInstallOnIdle !== false
            ? gt("Will install automatically when idle, or restart now to update.")
            : gt("A new version of Botvis has been downloaded and verified.");

        const toastId = toastManager.add(
          stackedThreadToast({
            type: "info",
            title: showClientDistinction
              ? gt("{client}: v{version} ready to install", {
                  client: localClientLabel,
                  version: rawTarget.version,
                })
              : gt("Update {version} ready to install", { version: rawTarget.version }),
            description: (
              <>
                {descriptionText}
                {releaseLink}
              </>
            ),
            timeout: 0,
            actionProps: {
              children: showClientDistinction ? gt("Update client") : gt("Update now"),
              onClick: () => handleUpdateNow(rawTarget.version),
            },
            data: {
              dismissAfterVisibleMs: UPDATE_NOTICE_VISIBLE_MS,
              hideCopyButton: true,
              ...(canScheduleIdle
                ? {
                    secondaryActionProps: {
                      children: gt("Update when tasks finish"),
                      onClick: () => handleInstallWhenIdle(rawTarget.version),
                    },
                  }
                : {}),
              onClose: () => {
                if (activeToastRef.current?.toastId === toastId) {
                  activeToastRef.current = null;
                }
              },
            },
          }),
        );
        activeToastRef.current = {
          toastId,
          kind,
          version: rawTarget.version,
        };
        return;
      }

      const isManualOnly = isDesktopUpdateManualOnly(effectiveState);
      const showManualDownload = shouldShowDesktopUpdateManualDownload(effectiveState);

      const toastId = toastManager.add(
        stackedThreadToast({
          type: rawTarget.failedDownload ? "warning" : "info",
          title: rawTarget.failedDownload
            ? showClientDistinction
              ? gt("{client}: download failed", { client: localClientLabel })
              : gt("Download failed")
            : showClientDistinction
              ? gt("{client}: update available", { client: localClientLabel })
              : gt("Update available"),
          description: (
            <>
              {rawTarget.failedDownload
                ? (effectiveState.message ??
                  gt("Download failed for {version}. Retry or download manually.", {
                    version: rawTarget.version,
                  }))
                : isManualOnly
                  ? gt(
                      "Automatic update is not available for this platform. Download {version} manually.",
                      { version: rawTarget.version },
                    )
                  : gt("Update {version} is available.", { version: rawTarget.version })}
              {showManualDownload && !isManualOnly ? manualDownloadLink : null}
              {releaseLink}
            </>
          ),
          timeout: 0,
          actionProps: {
            children: rawTarget.failedDownload
              ? gt("Retry")
              : isManualOnly
                ? gt("Manual download")
                : showClientDistinction
                  ? gt("Update client")
                  : gt("Update now"),
            onClick: () => {
              if (isManualOnly && !rawTarget.failedDownload) {
                closeActiveToast(activeToastRef);
                void openDesktopUpdateManualDownload(bridge, manualDownloadUrl);
                return;
              }
              handleDownloadNow();
            },
          },
          data: {
            dismissAfterVisibleMs: UPDATE_NOTICE_VISIBLE_MS,
            hideCopyButton: true,
            ...(rawTarget.failedDownload && bridge
              ? {
                  secondaryActionProps: {
                    children: gt("Manual download"),
                    onClick: () => {
                      void openDesktopUpdateManualDownload(bridge, manualDownloadUrl);
                    },
                  },
                }
              : {}),
            onClose: () => {
              if (activeToastRef.current?.toastId === toastId) {
                activeToastRef.current = null;
              }
            },
          },
        }),
      );
      activeToastRef.current = {
        toastId,
        kind,
        version: rawTarget.version,
      };
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors desktop updater state transitions into non-blocking toastManager notifications
  useEffect(() => {
    syncUpdateToast(state, localInstallingVersion);
  }, [state, localInstallingVersion]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes any active update toast when the coordinator unmounts
  useEffect(
    () => () => {
      closeActiveToast(activeToastRef);
    },
    [],
  );

  return null;
}
