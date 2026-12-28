import { plainErrorSentence } from "@t3tools/client-runtime/errors";
import { msg, useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { APP_BASE_NAME, APP_STAGE_LABEL, APP_VERSION } from "../../branding";
import { confirmAndInstallLocalUpdate } from "../../sidebarNotifications/useSidebarUpdates";
import { useDesktopUpdateState } from "../../state/desktopUpdate";
import { isDesktopUpdateCheckBusy } from "../desktopUpdate.logic";
import { showDesktopUpdateDownloadedToast } from "../desktopUpdate.toast";
import { downloadLocalUpdate, installLocalUpdate } from "../sidebar/SidebarUpdatePill";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { buildDesktopApplicationMenuState } from "./desktopMenu.logic";

export function DesktopMenuCoordinator() {
  const gt = useGT();
  const resolveMessage = useMessages();
  const updateState = useDesktopUpdateState();
  const [checking, setChecking] = useState(false);
  const lastSentRef = useRef<string | null>(null);

  const menuState = buildDesktopApplicationMenuState({
    appName: APP_BASE_NAME,
    stageLabel: APP_STAGE_LABEL,
    currentVersion: APP_VERSION,
    updateState,
    checking,
    resolve: resolveMessage,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes localized OS menu bar and tray update labels to the native desktop shell whenever locale or update state changes
  useEffect(() => {
    const setApplicationMenuState = window.desktopBridge?.setApplicationMenuState;
    if (!setApplicationMenuState) return;
    const serialized = JSON.stringify(menuState);
    if (lastSentRef.current === serialized) return;
    lastSentRef.current = serialized;
    void setApplicationMenuState(menuState).catch(() => {
      if (lastSentRef.current === serialized) {
        lastSentRef.current = null;
      }
    });
  }, [menuState]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to native OS menu bar and tray update actions
  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!bridge?.onMenuAction) return;

    return bridge.onMenuAction((action) => {
      if (action === "updates.check") {
        setChecking(true);
        void bridge
          .checkForUpdate()
          .then((result) => {
            if (!result.checked) {
              if (isDesktopUpdateCheckBusy(result.state)) return;
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: resolveMessage(msg("Could not check for updates")),
                  description:
                    result.state.message ??
                    resolveMessage(msg("Automatic updates are not available in this build.")),
                }),
              );
              return;
            }
            if (result.state.status === "downloaded") {
              showDesktopUpdateDownloadedToast(bridge, result.state);
              return;
            }
            if (result.state.status === "available") {
              const version = result.state.availableVersion;
              toastManager.add(
                stackedThreadToast({
                  type: "info",
                  title: resolveMessage(msg("Update available")),
                  description: version
                    ? resolveMessage(
                        msg("{appName} v{version} is available to download.", {
                          appName: APP_BASE_NAME,
                          version,
                        }),
                      )
                    : resolveMessage(
                        msg("A new version of {appName} is available.", {
                          appName: APP_BASE_NAME,
                        }),
                      ),
                }),
              );
              return;
            }
            if (result.state.status === "up-to-date" && !result.state.ota) {
              toastManager.add(
                stackedThreadToast({
                  type: "info",
                  title: resolveMessage(msg("You're up to date")),
                  description: resolveMessage(
                    msg("{appName} v{version} is the latest version.", {
                      appName: APP_BASE_NAME,
                      version: result.state.webOtaVersion || result.state.currentVersion,
                    }),
                  ),
                }),
              );
            }
          })
          .catch((error) => {
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: resolveMessage(msg("Could not check for updates")),
                description: plainErrorSentence(error),
              }),
            );
          })
          .finally(() => {
            setChecking(false);
          });
        return;
      }

      if (action === "updates.download") {
        void downloadLocalUpdate(bridge, { notifyDownloaded: true });
        return;
      }

      if (action === "updates.install") {
        if (updateState) {
          void confirmAndInstallLocalUpdate(bridge, updateState, gt);
        } else {
          void installLocalUpdate(bridge);
        }
      }
    });
  }, [gt, resolveMessage, updateState]);

  return null;
}
