import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages } from "gt-react";
import {
  AlertCircleIcon,
  ArrowUpRightIcon,
  CheckCircle2Icon,
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  RefreshCwIcon,
  RotateCwIcon,
  Settings2Icon,
} from "lucide-react";
import { memo, useState } from "react";

import { APP_BASE_NAME, APP_STAGE_LABEL, APP_VERSION } from "~/branding";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import { useSidebarUpdates } from "~/sidebarNotifications/useSidebarUpdates";
import { formatRelativeTimeLabel } from "~/timestampFormat";
import { canCheckForUpdate } from "../desktopUpdate.logic";
import { T3Wordmark } from "../T3Wordmark";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { useSidebar } from "../ui/sidebar";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { ReleaseHistoryDialog } from "./ReleaseHistoryDialog";
import {
  resolveVersionBadgePresentation,
  type VersionBadgeTone,
} from "./sidebarVersionBadge.logic";
import { UpdateEverythingDialog } from "./UpdateEverythingDialog";

function triggerToneClassName(tone: VersionBadgeTone, onBackdrop: boolean): string {
  if (onBackdrop) {
    switch (tone) {
      case "ready":
        return "border-success/40 bg-success/20 text-white hover:bg-success/30";
      case "available":
      case "downloading":
        return "border-info/40 bg-info/20 text-white hover:bg-info/30";
      case "error":
        return "border-warning/40 bg-warning/20 text-white hover:bg-warning/30";
      case "checking":
      case "idle":
        return "border-transparent text-white/75 hover:border-white/20 hover:bg-white/10 hover:text-white";
    }
  }

  switch (tone) {
    case "ready":
      return "border-success/25 bg-success/10 text-success-foreground hover:border-success/35 hover:bg-success/15";
    case "available":
    case "downloading":
      return "border-info/25 bg-info/10 text-info-foreground hover:border-info/35 hover:bg-info/15";
    case "error":
      return "border-warning/25 bg-warning-surface text-warning-foreground hover:border-warning/35 hover:bg-warning/15";
    case "checking":
    case "idle":
      return "border-sidebar-border/70 bg-sidebar-row-hover/45 text-sidebar-muted-foreground hover:border-sidebar-border hover:bg-sidebar-row-hover hover:text-sidebar-foreground";
  }
}

export const SidebarVersionBadge = memo(function SidebarVersionBadge({
  onBackdrop = false,
}: {
  readonly onBackdrop?: boolean;
}) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const updates = useSidebarUpdates();
  const [open, setOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  const hasDesktopBridge = Boolean(bridge);
  const { state, action, everything, run, pending } = updates;

  const presentation = resolveVersionBadgePresentation({
    currentVersion: APP_VERSION,
    state,
    action,
    hasOtherUpdates: everything.hasUpdates,
    otherUpdateCount: everything.rows.length,
    running: run !== null,
    checking: pending,
  });

  const { copyToClipboard, isCopied } = useCopyToClipboard<void>({
    target: {
      target: "version",
      unavailableMessage: msg("Clipboard API is unavailable while copying version."),
      failureMessage: msg("Failed to copy version to the clipboard."),
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not copy version"),
          description: error.message,
        }),
      );
    },
  });

  const canCheck = hasDesktopBridge && canCheckForUpdate(state);
  const latestReleaseNotes = state?.releaseNotes[0]?.items.slice(0, 3) ?? [];
  const checkedAtLabel = state?.checkedAt
    ? formatRelativeTimeLabel(state.checkedAt, undefined, resolveMessage)
    : null;

  const openReleaseNotes = () => {
    setOpen(false);
    setHistoryOpen(true);
  };

  const openAboutSettings = () => {
    setOpen(false);
    if (isMobile) setOpenMobile(false);
    void navigate({ to: "/settings/about" });
  };

  const triggerAriaLabel =
    presentation.tone === "ready"
      ? gt("Botvis {version}, update ready to install", { version: presentation.compactVersion })
      : presentation.tone === "available"
        ? gt("Botvis {version}, update available", { version: presentation.compactVersion })
        : presentation.tone === "downloading"
          ? gt("Botvis {version}, downloading update", { version: presentation.compactVersion })
          : gt("Botvis {version}", { version: presentation.compactVersion });

  return (
    <>
      <div className="pointer-events-auto inline-flex h-5 max-w-full min-w-0 items-center gap-2 [-webkit-app-region:no-drag] group-data-[sidebar-compact=true]/sidebar-wrapper:hidden">
        <T3Wordmark aria-hidden className="size-3.5 shrink-0 rounded-xs" />
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            render={
              <button
                type="button"
                data-sidebar-version-badge=""
                data-version-badge-tone={presentation.tone}
                aria-label={triggerAriaLabel}
                className={cn(
                  "inline-flex h-5 max-w-full min-w-0 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-1.5 text-2xs leading-none font-medium transition-colors outline-none",
                  "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  triggerToneClassName(presentation.tone, onBackdrop),
                )}
              />
            }
          >
            {presentation.tone === "checking" || presentation.tone === "downloading" ? (
              <RefreshCwIcon aria-hidden className="size-2.5 shrink-0 animate-spin" />
            ) : presentation.tone === "ready" ? (
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-success" />
            ) : presentation.tone === "available" ? (
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-info" />
            ) : presentation.tone === "error" ? (
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning" />
            ) : null}

            <span className="shrink-0 font-mono whitespace-nowrap tabular-nums tracking-tight">
              {presentation.compactVersion}
            </span>

            {presentation.tone === "ready" ? (
              <>
                <span aria-hidden className="opacity-45">
                  ·
                </span>
                <span className="shrink-0">
                  <T>Restart</T>
                </span>
              </>
            ) : presentation.tone === "available" ? (
              <>
                <span aria-hidden className="opacity-45">
                  ·
                </span>
                <span className="shrink-0">
                  <T>Update</T>
                </span>
              </>
            ) : presentation.tone === "downloading" ? (
              <>
                <span aria-hidden className="opacity-45">
                  ·
                </span>
                <span className="shrink-0 font-mono tabular-nums">
                  {presentation.downloadPercent !== null
                    ? `${presentation.downloadPercent}%`
                    : gt("Updating")}
                </span>
              </>
            ) : null}
          </PopoverTrigger>

          <PopoverPopup align="start" side="bottom" sideOffset={6} padding="compact" width="sm">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <T3Wordmark aria-hidden className="size-4 shrink-0 rounded-xs" />
                <span className="truncate text-xs font-semibold text-foreground">
                  {APP_BASE_NAME}
                </span>
                {APP_STAGE_LABEL ? (
                  <span className="rounded-full bg-muted px-1.5 py-0.5 text-2xs leading-none font-medium text-muted-foreground">
                    {APP_STAGE_LABEL}
                  </span>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => copyToClipboard(presentation.fullVersion, undefined)}
                aria-label={gt("Copy version {version}", { version: presentation.fullVersion })}
                className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-2xs text-muted-foreground tabular-nums transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <span>v{presentation.fullVersion}</span>
                {isCopied ? (
                  <CheckIcon aria-hidden className="size-3 text-success-foreground" />
                ) : (
                  <CopyIcon aria-hidden className="size-3 opacity-65" />
                )}
              </button>
            </div>

            <div className="mt-2.5 rounded-lg border border-border/60 bg-muted/35 p-2.5">
              {presentation.tone === "ready" ? (
                <div className="flex flex-col gap-2">
                  <div className="flex items-start gap-2">
                    <RotateCwIcon
                      aria-hidden
                      className="mt-0.5 size-3.5 shrink-0 text-success-foreground"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-foreground">
                        {presentation.targetVersion
                          ? gt("v{version} is ready to install", {
                              version: presentation.targetVersion,
                            })
                          : gt("Update is ready to install")}
                      </p>
                      <p className="mt-0.5 text-2xs leading-4 text-muted-foreground">
                        {state?.installPendingIdle ? (
                          <T>Will install automatically when active tasks finish.</T>
                        ) : (
                          <T>Restart the app to apply the downloaded update.</T>
                        )}
                      </p>
                    </div>
                  </div>
                  <Button
                    size="xs"
                    className="w-full"
                    disabled={pending}
                    onClick={() => {
                      setOpen(false);
                      updates.install();
                    }}
                  >
                    <RotateCwIcon aria-hidden className="size-3.5" />
                    <T>Restart to update</T>
                  </Button>
                </div>
              ) : presentation.tone === "downloading" ? (
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="truncate font-medium text-foreground">
                      {presentation.targetVersion
                        ? gt("Downloading v{version}…", { version: presentation.targetVersion })
                        : gt("Downloading update…")}
                    </span>
                    {presentation.downloadPercent !== null ? (
                      <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                        {presentation.downloadPercent}%
                      </span>
                    ) : null}
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-info transition-[width] duration-200"
                      style={{ width: `${presentation.downloadPercent ?? 18}%` }}
                    />
                  </div>
                </div>
              ) : presentation.tone === "available" && presentation.isAppUpdate ? (
                <div className="flex flex-col gap-2">
                  <div className="flex items-start gap-2">
                    <DownloadIcon
                      aria-hidden
                      className="mt-0.5 size-3.5 shrink-0 text-info-foreground"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-foreground">
                        <T>New version available</T>
                      </p>
                      {presentation.targetVersion ? (
                        <p className="mt-0.5 font-mono text-2xs text-muted-foreground tabular-nums">
                          v{presentation.fullVersion} → v{presentation.targetVersion}
                        </p>
                      ) : null}
                    </div>
                  </div>
                  {latestReleaseNotes.length > 0 ? (
                    <ul className="space-y-1 border-t border-border/50 pt-2 text-2xs leading-4 text-muted-foreground">
                      {latestReleaseNotes.map((item) => (
                        <li key={item} className="line-clamp-2 pl-2.5 -indent-2.5">
                          · {item}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  <Button
                    size="xs"
                    className="w-full"
                    disabled={pending}
                    onClick={() => {
                      updates.download();
                    }}
                  >
                    <DownloadIcon aria-hidden className="size-3.5" />
                    <T>Download update</T>
                  </Button>
                </div>
              ) : presentation.tone === "available" ? (
                <div className="flex flex-col gap-2">
                  <div className="flex items-start gap-2">
                    <DownloadIcon
                      aria-hidden
                      className="mt-0.5 size-3.5 shrink-0 text-info-foreground"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-foreground">
                        {gt(
                          "{count, plural, one {# update available} other {# updates available}}",
                          {
                            count: Math.max(1, presentation.otherUpdateCount),
                          },
                        )}
                      </p>
                      <p className="mt-0.5 text-2xs leading-4 text-muted-foreground">
                        <T>Updates are available for connected servers or provider CLIs.</T>
                      </p>
                    </div>
                  </div>
                  <Button
                    size="xs"
                    className="w-full"
                    disabled={pending}
                    onClick={() => {
                      setOpen(false);
                      updates.updateEverything();
                    }}
                  >
                    <DownloadIcon aria-hidden className="size-3.5" />
                    <T>Update all</T>
                  </Button>
                </div>
              ) : presentation.tone === "error" ? (
                <div className="flex flex-col gap-2">
                  <div className="flex items-start gap-2">
                    <AlertCircleIcon
                      aria-hidden
                      className="mt-0.5 size-3.5 shrink-0 text-warning-foreground"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-foreground">
                        <T>Update issue</T>
                      </p>
                      <p className="mt-0.5 line-clamp-3 text-2xs leading-4 text-muted-foreground">
                        {state?.message ?? gt("Could not check for updates.")}
                      </p>
                    </div>
                  </div>
                  {canCheck ? (
                    <Button
                      size="xs"
                      variant="outline"
                      className="w-full"
                      disabled={pending}
                      onClick={updates.checkForUpdate}
                    >
                      <RefreshCwIcon
                        aria-hidden
                        className={cn("size-3.5", pending && "animate-spin")}
                      />
                      <T>Try again</T>
                    </Button>
                  ) : null}
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  <div className="flex items-start gap-2">
                    <CheckCircle2Icon
                      aria-hidden
                      className="mt-0.5 size-3.5 shrink-0 text-success-foreground"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-foreground">
                        {presentation.tone === "checking" ? (
                          <T>Checking for updates…</T>
                        ) : (
                          <T>You're up to date</T>
                        )}
                      </p>
                      {checkedAtLabel ? (
                        <p className="mt-0.5 text-2xs leading-4 text-muted-foreground">
                          {gt("Checked {time}", { time: checkedAtLabel })}
                        </p>
                      ) : !hasDesktopBridge ? (
                        <p className="mt-0.5 text-2xs leading-4 text-muted-foreground">
                          <T>Running in browser mode.</T>
                        </p>
                      ) : null}
                    </div>
                  </div>
                  {canCheck ? (
                    <Button
                      size="xs"
                      variant="outline"
                      className="w-full"
                      disabled={pending || presentation.tone === "checking"}
                      onClick={updates.checkForUpdate}
                    >
                      <RefreshCwIcon
                        aria-hidden
                        className={cn(
                          "size-3.5",
                          (pending || presentation.tone === "checking") && "animate-spin",
                        )}
                      />
                      <T>Check for updates</T>
                    </Button>
                  ) : null}
                </div>
              )}
            </div>

            <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-border/50 pt-2">
              <button
                type="button"
                onClick={openReleaseNotes}
                className="inline-flex cursor-pointer items-center gap-1 rounded-sm text-2xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <span>
                  <T>Release notes</T>
                </span>
                <ArrowUpRightIcon aria-hidden className="size-3" />
              </button>
              <button
                type="button"
                onClick={openAboutSettings}
                className="inline-flex cursor-pointer items-center gap-1 rounded-sm text-2xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <Settings2Icon aria-hidden className="size-3" />
                <span>
                  <T>About</T>
                </span>
              </button>
            </div>
          </PopoverPopup>
        </Popover>
      </div>

      <ReleaseHistoryDialog
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        currentVersion={presentation.fullVersion}
        updaterNotes={state?.releaseNotes}
      />

      <UpdateEverythingDialog
        open={updates.confirmingEverything}
        onOpenChange={updates.setConfirmingEverything}
        version={everything.version}
        providerCount={everything.providerCount}
        rows={everything.rows}
        restarts={everything.restarts}
        busy={pending}
        onConfirm={updates.runEverything}
      />
    </>
  );
});
