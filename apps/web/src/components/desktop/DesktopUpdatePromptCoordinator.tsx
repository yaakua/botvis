import { useGT } from "gt-react";
import { ArrowDownToLineIcon, ClockIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useDesktopUpdateState } from "../../state/desktopUpdate";
import { useVisibleThreadShells } from "../../state/entities";
import { getDesktopUpdateReleaseUrl } from "../desktopUpdate.logic";
import { openDesktopUpdateReleaseNotes } from "../desktopUpdate.toast";
import { installLocalUpdate } from "../sidebar/SidebarUpdatePill";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { toastManager } from "../ui/toast";
import {
  readUpdatePromptSnooze,
  shouldPromptDownloadedUpdate,
  shouldReportUserActivity,
  type UpdatePromptSnooze,
  writeUpdatePromptSnooze,
} from "./desktopUpdatePrompt.logic";

export function DesktopUpdatePromptCoordinator() {
  const gt = useGT();
  const state = useDesktopUpdateState();
  const threads = useVisibleThreadShells(true);
  const [snooze, setSnooze] = useState<UpdatePromptSnooze | null>(() => readUpdatePromptSnooze());
  const [promptCheckNowMs, setPromptCheckNowMs] = useState<number>(() => Date.now());
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const [schedulingIdle, setSchedulingIdle] = useState(false);
  const lastActivityReportedRef = useRef<number | null>(null);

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
    return () => {
      window.removeEventListener("pointerdown", handleActivity);
      window.removeEventListener("keydown", handleActivity);
    };
  }, []);

  const downloadedVersion = state?.downloadedVersion ?? null;
  // Refresh the snooze evaluation timestamp whenever a downloaded version becomes ready.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-evaluates snooze expiration against a timer when a snoozed update expires
  useEffect(() => {
    if (!snooze || snooze.version !== downloadedVersion) return;
    const delayMs = Math.max(0, snooze.untilMs - Date.now());
    const timer = window.setTimeout(() => {
      setPromptCheckNowMs(Date.now());
      setDismissedVersion((prev) => (prev === downloadedVersion ? null : prev));
    }, delayMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [downloadedVersion, snooze]);

  const open =
    downloadedVersion !== null &&
    dismissedVersion !== downloadedVersion &&
    shouldPromptDownloadedUpdate({
      state,
      snooze,
      nowMs: promptCheckNowMs,
    });

  if (!open || !state || !downloadedVersion) {
    return null;
  }

  const releaseNote = state.releaseNotes[0] ?? null;
  const releaseUrl = getDesktopUpdateReleaseUrl(downloadedVersion);
  const canScheduleIdle = typeof window.desktopBridge?.scheduleInstallWhenIdle === "function";

  const handleLater = () => {
    const nowMs = Date.now();
    const nextSnooze = writeUpdatePromptSnooze(downloadedVersion, nowMs);
    setPromptCheckNowMs(nowMs);
    setSnooze(nextSnooze);
    setDismissedVersion(downloadedVersion);
  };

  const handleInstallWhenIdle = async () => {
    const bridge = window.desktopBridge;
    if (!bridge?.scheduleInstallWhenIdle || schedulingIdle) return;
    setSchedulingIdle(true);
    try {
      await bridge.scheduleInstallWhenIdle(true);
      setDismissedVersion(downloadedVersion);
      toastManager.add({
        type: "info",
        title: gt("Update scheduled"),
        description: gt(
          "Botvis {version} will install automatically once running tasks finish.",
          { version: downloadedVersion },
        ),
      });
    } finally {
      setSchedulingIdle(false);
    }
  };

  const handleUpdateNow = async () => {
    const bridge = window.desktopBridge;
    if (!bridge || installing) return;
    setInstalling(true);
    try {
      const ok = await installLocalUpdate(bridge, undefined, downloadedVersion);
      if (ok) {
        setDismissedVersion(downloadedVersion);
      }
    } finally {
      setInstalling(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !installing && !schedulingIdle) {
          handleLater();
        }
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <span className="inline-flex items-center gap-2">
              <ArrowDownToLineIcon className="size-4 text-primary" />
              <span>{gt("Update {version} ready to install", { version: downloadedVersion })}</span>
            </span>
          </DialogTitle>
          <DialogDescription>
            {gt("A new version of Botvis has been downloaded and verified.")}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="space-y-3">
            {releaseNote && (releaseNote.intro || releaseNote.items.length > 0) ? (
              <div className="space-y-1.5 rounded-lg border border-border/70 bg-muted/25 p-3 text-xs">
                {releaseNote.intro ? (
                  <p className="text-foreground/90">{releaseNote.intro}</p>
                ) : null}
                {releaseNote.items.length > 0 ? (
                  <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
                    {releaseNote.items.slice(0, 5).map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                ) : null}
                {releaseUrl ? (
                  <button
                    type="button"
                    className="pt-1 text-xs font-medium text-primary hover:underline"
                    onClick={() =>
                      void openDesktopUpdateReleaseNotes(window.desktopBridge, releaseUrl)
                    }
                  >
                    {gt("View full release notes")}
                  </button>
                ) : null}
              </div>
            ) : null}

            {runningTaskCount > 0 ? (
              <Alert variant="warning">
                <TriangleAlertIcon />
                <AlertDescription>
                  {gt(
                    "{count, plural, one {{count} task is currently running. Updating now will interrupt it, or you can install automatically when it finishes.} other {{count} tasks are currently running. Updating now will interrupt them, or you can install automatically when they finish.}}",
                    { count: runningTaskCount },
                  )}
                </AlertDescription>
              </Alert>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter className="flex-wrap">
          <Button
            type="button"
            variant="outline"
            disabled={installing || schedulingIdle}
            onClick={handleLater}
          >
            {gt("Later")}
          </Button>
          {runningTaskCount > 0 && canScheduleIdle ? (
            <Button
              type="button"
              variant="secondary"
              disabled={installing || schedulingIdle}
              onClick={() => void handleInstallWhenIdle()}
            >
              <ClockIcon className="size-3.5" />
              {schedulingIdle ? gt("Scheduling…") : gt("Update when tasks finish")}
            </Button>
          ) : null}
          <Button
            type="button"
            disabled={installing || schedulingIdle}
            onClick={() => void handleUpdateNow()}
          >
            {installing ? gt("Updating…") : gt("Update now")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
