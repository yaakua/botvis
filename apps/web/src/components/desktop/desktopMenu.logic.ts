import type {
  DesktopApplicationMenuState,
  DesktopApplicationMenuUpdateAction,
  DesktopUpdateState,
} from "@t3tools/contracts";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";
import {
  canCheckForUpdate,
  getDesktopUpdateDownloadedVersion,
  resolveDesktopUpdateButtonAction,
} from "../desktopUpdate.logic";

export interface BuildDesktopApplicationMenuStateInput {
  readonly appName: string;
  readonly stageLabel: string;
  readonly currentVersion: string;
  readonly updateState: DesktopUpdateState | null;
  readonly checking?: boolean;
  readonly resolve?: MessageResolver;
}

function normalizeVersionDisplay(raw: string | null | undefined): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return "0.0.0";
  return trimmed.startsWith("v") || trimmed.startsWith("V") ? trimmed.slice(1) : trimmed;
}

export function resolveDesktopMenuUpdateItem(
  updateState: DesktopUpdateState | null,
  checking: boolean,
  resolve: MessageResolver = m,
): {
  readonly action: DesktopApplicationMenuUpdateAction;
  readonly label: string;
} {
  if (checking || updateState?.status === "checking") {
    return {
      action: "checking",
      label: resolve(msg("Checking for Updates...")),
    };
  }

  if (updateState?.installing) {
    return {
      action: "installing",
      label: resolve(msg("Installing Update...")),
    };
  }

  if (updateState?.status === "downloading") {
    const label =
      typeof updateState.downloadPercent === "number"
        ? resolve(
            msg("Downloading Update ({percent}%)...", {
              percent: Math.floor(updateState.downloadPercent),
            }),
          )
        : resolve(msg("Downloading Update..."));
    return {
      action: "downloading",
      label,
    };
  }

  if (updateState) {
    const buttonAction = resolveDesktopUpdateButtonAction(updateState);
    if (buttonAction === "install") {
      const targetVersion = getDesktopUpdateDownloadedVersion(updateState);
      return {
        action: "install",
        label: targetVersion
          ? resolve(
              msg("Restart to Update (v{version})", {
                version: normalizeVersionDisplay(targetVersion),
              }),
            )
          : resolve(msg("Restart to Update")),
      };
    }

    if (buttonAction === "download") {
      const targetVersion = updateState.availableVersion;
      return {
        action: "download",
        label: targetVersion
          ? resolve(
              msg("Download Update (v{version})...", {
                version: normalizeVersionDisplay(targetVersion),
              }),
            )
          : resolve(msg("Download Update...")),
      };
    }

    if (!canCheckForUpdate(updateState) && updateState.status === "disabled") {
      return {
        action: "disabled",
        label: resolve(msg("Updates Unavailable")),
      };
    }
  }

  return {
    action: "check",
    label: resolve(msg("Check for Updates...")),
  };
}

export function buildDesktopApplicationMenuState({
  appName,
  stageLabel,
  currentVersion,
  updateState,
  checking = false,
  resolve = m,
}: BuildDesktopApplicationMenuStateInput): DesktopApplicationMenuState {
  const effectiveVersion = normalizeVersionDisplay(updateState?.currentVersion ?? currentVersion);
  const updateItem = resolveDesktopMenuUpdateItem(updateState, checking, resolve);
  const trimmedStage = stageLabel.trim();
  const aboutVersionLine = trimmedStage
    ? resolve(
        msg("Version {version} ({stage})", { version: effectiveVersion, stage: trimmedStage }),
      )
    : resolve(msg("Version {version}", { version: effectiveVersion }));
  const aboutDescription = resolve(msg("Bot-first multi-agent project management console"));

  return {
    version: effectiveVersion,
    updateAction: updateItem.action,
    labels: {
      appMenu: appName,
      about: resolve(msg("About {appName}", { appName })),
      aboutTitle: resolve(msg("About {appName}", { appName })),
      aboutMessage: `${aboutVersionLine}\n${aboutDescription}`,
      version: resolve(msg("Version {version}", { version: effectiveVersion })),
      updateAction: updateItem.label,
      settings: resolve(msg("Settings...")),
      services: resolve(msg("Services")),
      hide: resolve(msg("Hide {appName}", { appName })),
      hideOthers: resolve(msg("Hide Others")),
      showAll: resolve(msg("Show All")),
      quit: resolve(msg("Quit {appName}", { appName })),
      file: resolve(msg("File")),
      newWindow: resolve(msg("New Window")),
      windowChoice: resolve(
        msg(
          "Share the current Botvis account and projects, or start fresh to sign in with another account.",
        ),
      ),
      shareWindow: resolve(msg("Use Current Login")),
      freshWindow: resolve(msg("Fresh Window")),
      providerChoice: resolve(
        msg(
          "Reuse local AI providers and CLI sign-ins? Changes to shared CLI sign-ins affect both windows. The Botvis account and projects stay separate.",
        ),
      ),
      reuseProviders: resolve(msg("Reuse Providers")),
      setupProviders: resolve(msg("Set Up Manually")),
      windowCancel: resolve(msg("Cancel")),
      windowError: resolve(msg("Could not open a new window")),
      closeWindow: resolve(msg("Close Window")),
      quitShort: resolve(msg("Quit")),
      edit: resolve(msg("Edit")),
      undo: resolve(msg("Undo")),
      redo: resolve(msg("Redo")),
      cut: resolve(msg("Cut")),
      copy: resolve(msg("Copy")),
      paste: resolve(msg("Paste")),
      pasteAsText: resolve(msg("Paste as Text")),
      delete: resolve(msg("Delete")),
      selectAll: resolve(msg("Select All")),
      view: resolve(msg("View")),
      toggleSidebar: resolve(msg("Toggle Sidebar")),
      reload: resolve(msg("Reload")),
      forceReload: resolve(msg("Force Reload")),
      toggleDeveloperTools: resolve(msg("Toggle Developer Tools")),
      actualSize: resolve(msg("Actual Size")),
      zoomIn: resolve(msg("Zoom In")),
      zoomOut: resolve(msg("Zoom Out")),
      toggleFullScreen: resolve(msg("Toggle Full Screen")),
      navigate: resolve(msg("Navigate")),
      navBots: resolve(msg("Bots")),
      navInbox: resolve(msg("Inbox")),
      navProjects: resolve(msg("Projects")),
      navSchedules: resolve(msg("Schedules")),
      navAccounts: resolve(msg("Accounts")),
      navApprovals: resolve(msg("Approvals")),
      navSettings: resolve(msg("Settings")),
      window: resolve(msg("Window")),
      minimize: resolve(msg("Minimize")),
      zoom: resolve(msg("Zoom")),
      bringAllToFront: resolve(msg("Bring All to Front")),
      help: resolve(msg("Help")),
    },
  };
}
