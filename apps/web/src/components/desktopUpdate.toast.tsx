import type { DesktopBridge, DesktopUpdateState } from "@t3tools/contracts";
import { msg, T } from "gt-react";
import { ArrowRightIcon } from "lucide-react";

import {
  getDesktopUpdateDownloadedVersion,
  getDesktopUpdateReleaseUrl,
} from "./desktopUpdate.logic";
import { ensureLocalApi } from "../localApi";
import { m } from "../i18n/messages";
import { toastManager } from "./ui/toast";

export async function confirmDesktopOTA(version: string) {
  const bridge = window.desktopBridge;
  if (!bridge?.applyPendingOTA) return;
  try {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      m(
        msg(
          "Apply {version} now? Restarting the local server may interrupt active tasks. Cancel to wait until they finish.",
          { version },
        ),
      ),
      { initialFocus: "cancel" },
    );
    if (!confirmed) return;
    if (await bridge.applyPendingOTA(version)) return;
    const current = await bridge.getUpdateState();
    if (current.webOtaVersion === version || current.ota?.phase === "error") return;
  } catch {
    toastManager.add({
      type: "error",
      title: m(msg("Update failed. Check for updates to retry.")),
    });
    return;
  }
  toastManager.add({ type: "info", title: m(msg("Check for updates")) });
}

type DesktopUpdateShell = Pick<DesktopBridge, "openExternal">;

export async function openDesktopUpdateReleaseNotes(
  shell: DesktopUpdateShell | undefined,
  releaseUrl: string,
): Promise<void> {
  try {
    if (shell && (await shell.openExternal(releaseUrl))) return;
  } catch {}
  toastManager.add({ type: "error", title: m(msg("Unable to open release notes")) });
}

export async function openDesktopUpdateManualDownload(
  shell: DesktopUpdateShell | undefined,
  downloadUrl: string,
): Promise<void> {
  try {
    if (shell && (await shell.openExternal(downloadUrl))) return;
  } catch {}
  if (typeof window !== "undefined") {
    const opened = window.open(downloadUrl, "_blank", "noopener,noreferrer");
    if (opened) return;
  }
  toastManager.add({ type: "error", title: m(msg("Unable to open download link")) });
}

export function ManualDownloadLink({
  shell,
  downloadUrl,
  className,
}: {
  shell: DesktopUpdateShell | undefined;
  downloadUrl: string;
  className?: string;
}) {
  return (
    <button
      className={
        className ??
        "ml-2 inline cursor-pointer text-muted-foreground underline decoration-dotted underline-offset-4 transition-colors hover:text-foreground"
      }
      onClick={() => {
        void openDesktopUpdateManualDownload(shell, downloadUrl);
      }}
      type="button"
    >
      <T>Manual download</T>
      <ArrowRightIcon
        aria-hidden
        className="ml-1 inline size-3 -rotate-45 align-[-0.125em]"
        strokeWidth={2.25}
      />
    </button>
  );
}

export function ReleaseNotesLink({
  shell,
  releaseUrl,
}: {
  shell: DesktopUpdateShell;
  releaseUrl: string;
}) {
  return (
    <button
      className="ml-2 inline cursor-pointer text-muted-foreground underline decoration-dotted underline-offset-4 transition-colors hover:text-foreground"
      onClick={() => {
        void openDesktopUpdateReleaseNotes(shell, releaseUrl);
      }}
      type="button"
    >
      <T>Read more</T>
      <ArrowRightIcon
        aria-hidden
        className="ml-1 inline size-3 -rotate-45 align-[-0.125em]"
        strokeWidth={2.25}
      />
    </button>
  );
}

export function showDesktopUpdateDownloadedToast(
  shell: DesktopUpdateShell,
  state: DesktopUpdateState,
  locale?: string | null,
): void {
  const effectiveLocale =
    locale ?? (typeof document !== "undefined" ? document.documentElement.lang : undefined);
  const releaseUrl = getDesktopUpdateReleaseUrl(
    getDesktopUpdateDownloadedVersion(state),
    effectiveLocale,
  );
  toastManager.add({
    type: "success",
    title: m(msg("Update downloaded")),
    description: (
      <>
        <T>Restart the app from the update button to install it.</T>
        {releaseUrl ? <ReleaseNotesLink releaseUrl={releaseUrl} shell={shell} /> : null}
      </>
    ),
  });
}
