import { useLocation, useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages } from "gt-react";
import {
  AlertCircleIcon,
  ArrowUpRightIcon,
  CheckCircle2Icon,
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  InboxIcon,
  LaptopIcon,
  RefreshCwIcon,
  RotateCwIcon,
  Settings2Icon,
} from "lucide-react";
import { memo, useState } from "react";

import { useAtomValue } from "@effect/atom-react";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts";
import { desktopUpdateChannelOf } from "@t3tools/shared/cliRelease";
import { APP_BASE_NAME, APP_STAGE_LABEL, APP_VERSION } from "~/branding";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import { hasBotvisFeature } from "~/product/ProductSlots";
import { useSidebarUpdates } from "~/sidebarNotifications/useSidebarUpdates";
import { useSidebarInboxPendingCount } from "~/sidebarViewMode/sidebarViewMode";
import {
  isLocalHostEnvironment,
  useHasRemoteHosts,
  useIsRemoteHostActive,
  useResolvedActiveHostEnvironmentId,
} from "~/state/activeHost";
import { useEnvironments, type EnvironmentPresentation } from "~/state/environments";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { serverEnvironment } from "~/state/server";
import { formatRelativeTimeLabel } from "~/timestampFormat";
import {
  resolveServerConfigVersionMismatch,
  resolveServerSelfUpdateCapability,
  supportsDesktopAppUpdate,
} from "~/versionSkew";
import {
  ConnectionStatusDot,
  connectionPhaseDotClassName,
  connectionPhasePingClassName,
} from "../ConnectionStatusDot";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import {
  OutdatedServerUpdateAction,
  ServerUpdateAction,
  serverUpdateStageLabel,
} from "../ServerUpdateAction";
import {
  canCheckForUpdate,
  desktopOTA,
  describeDesktopOTA,
  desktopOTATaskCount,
  getDesktopUpdateButtonTooltip,
  getDesktopUpdateManualDownloadUrl,
} from "../desktopUpdate.logic";
import { confirmDesktopOTA, openDesktopUpdateManualDownload } from "../desktopUpdate.toast";
import { T3Wordmark } from "../T3Wordmark";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { useSidebar } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ReleaseHistoryDialog } from "./ReleaseHistoryDialog";
import {
  compareNormalizedVersions,
  normalizeVersionString,
  resolveLocalClientLabel,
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

export const SidebarInboxButton = memo(function SidebarInboxButton({
  onBackdrop = false,
  size = "xs",
  variant = "pill",
}: {
  readonly onBackdrop?: boolean;
  readonly size?: "xs" | "sm" | "md";
  readonly variant?: "pill" | "compact-tile";
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const { isMobile, setOpenMobile } = useSidebar();
  const pendingInboxCount = useSidebarInboxPendingCount();
  const isInboxOpen = pathname === "/inbox";

  if (!hasBotvisFeature) return null;

  const handleToggleInbox = () => {
    if (isMobile) setOpenMobile(false);
    if (isInboxOpen) {
      if (typeof window !== "undefined" && window.history.length > 1) {
        window.history.back();
      } else {
        void navigate({ to: "/$", params: { _splat: "botvis" } });
      }
      return;
    }
    void navigate({ to: "/$", params: { _splat: "inbox" } });
  };

  const inboxLabel = pendingInboxCount > 0 ? `${gt("Inbox")} (${pendingInboxCount})` : gt("Inbox");

  if (variant === "compact-tile") {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              data-testid="sidebar-inbox-button"
              data-active={isInboxOpen ? "true" : undefined}
              aria-label={inboxLabel}
              aria-pressed={isInboxOpen}
              onClick={handleToggleInbox}
              className={cn(
                "relative inline-flex h-8 w-full cursor-pointer items-center justify-center rounded-lg border transition-[background-color,border-color,color,transform] duration-150 outline-none [-webkit-app-region:no-drag] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:scale-95",
                isInboxOpen
                  ? "border-sidebar-foreground/25 bg-foreground/[0.09] text-sidebar-foreground dark:bg-white/[0.12]"
                  : pendingInboxCount > 0
                    ? "border-warning/30 bg-warning-surface text-warning-foreground hover:border-warning/45 hover:bg-warning/15"
                    : "border-sidebar-border/60 bg-sidebar-row-hover/35 text-sidebar-muted-foreground hover:border-sidebar-border hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
              )}
            />
          }
        >
          <InboxIcon aria-hidden className="size-3.5 shrink-0" />
          {pendingInboxCount > 0 ? (
            <span
              aria-hidden="true"
              className="absolute top-1 right-1 size-1.5 rounded-full bg-warning ring-2 ring-sidebar"
            />
          ) : null}
        </TooltipTrigger>
        <TooltipPopup side="right">{inboxLabel}</TooltipPopup>
      </Tooltip>
    );
  }

  const sizeClassName =
    size === "md"
      ? pendingInboxCount > 0
        ? "h-8 px-2.5"
        : "size-8 px-0"
      : size === "sm"
        ? pendingInboxCount > 0
          ? "h-7 px-2"
          : "size-7 px-0"
        : pendingInboxCount > 0
          ? "h-5 px-1.5"
          : "h-5 w-5 px-0";
  const iconClassName = size === "md" ? "size-4" : size === "sm" ? "size-3.5" : "size-3";
  const countClassName = size === "xs" ? "text-3xs" : "text-2xs";

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-testid="sidebar-inbox-button"
            data-active={isInboxOpen ? "true" : undefined}
            aria-label={inboxLabel}
            aria-pressed={isInboxOpen}
            onClick={handleToggleInbox}
            className={cn(
              "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1 rounded-full border transition-[background-color,border-color,color,transform] duration-150 outline-none [-webkit-app-region:no-drag] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              size !== "xs" && "active:scale-95",
              sizeClassName,
              isInboxOpen
                ? onBackdrop
                  ? "border-white/35 bg-white/20 text-white"
                  : "border-sidebar-foreground/30 bg-sidebar-foreground/12 text-sidebar-foreground"
                : pendingInboxCount > 0
                  ? onBackdrop
                    ? "border-warning/40 bg-warning/20 text-white hover:bg-warning/30"
                    : "border-warning/30 bg-warning-surface text-warning-foreground hover:border-warning/45 hover:bg-warning/15"
                  : onBackdrop
                    ? "border-transparent text-white/75 hover:border-white/20 hover:bg-white/10 hover:text-white"
                    : size === "xs"
                      ? "border-sidebar-border/70 bg-sidebar-row-hover/45 text-sidebar-muted-foreground hover:border-sidebar-border hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                      : "border-sidebar-border/75 bg-sidebar-row-hover/55 text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
            )}
          />
        }
      >
        <InboxIcon aria-hidden className={cn(iconClassName, "shrink-0")} />
        {pendingInboxCount > 0 ? (
          <span className={cn("font-mono leading-none font-semibold tabular-nums", countClassName)}>
            {pendingInboxCount > 99 ? "99+" : pendingInboxCount}
          </span>
        ) : null}
      </TooltipTrigger>
      <TooltipPopup side="bottom">{inboxLabel}</TooltipPopup>
    </Tooltip>
  );
});

function RemoteHostVersionCard({
  environment,
  isActive,
  localClientVersion,
  onOpenConnections,
}: {
  readonly environment: EnvironmentPresentation;
  readonly isActive: boolean;
  readonly localClientVersion: string;
  readonly onOpenConnections: () => void;
}) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const serverUpdateState = useAtomValue(
    serverEnvironment.updateStateAtom(environment.environmentId),
  );
  const rawServerVersion = environment.serverConfig?.environment.serverVersion ?? null;
  const serverVersion = rawServerVersion ? normalizeVersionString(rawServerVersion) : null;
  const versionMismatch = resolveServerConfigVersionMismatch(
    environment.serverConfig,
    resolveMessage,
  );
  const selfUpdate = resolveServerSelfUpdateCapability(environment.serverConfig);
  const desktopAppUpdate = supportsDesktopAppUpdate(environment.serverConfig);
  const isUnsupported = environment.connection.phase === "unsupported";
  const isConnected = environment.connection.phase === "connected";
  const isUpdating = serverUpdateState.status === "running";
  const canSelfUpdate =
    !isUnsupported &&
    versionMismatch !== null &&
    selfUpdate === "desktop-managed" &&
    desktopAppUpdate;
  const versionCompare = compareNormalizedVersions(serverVersion, localClientVersion);
  const isRemoteNewer = versionCompare !== null && versionCompare > 0;
  const machineKind = environment.serverConfig
    ? resolveEnvironmentMachineKind(environment.serverConfig)
    : "server";

  const statusText = isUpdating
    ? serverUpdateStageLabel(serverUpdateState.stage, resolveMessage)
    : isUnsupported
      ? gt("Remote host update required")
      : versionMismatch !== null
        ? gt("Remote host update available")
        : !isConnected
          ? environment.connection.phase === "connecting" ||
            environment.connection.phase === "reconnecting"
            ? gt("Connecting to remote host…")
            : gt("Remote host offline")
          : isRemoteNewer
            ? gt("Newer than this client")
            : gt("Remote host is up to date");

  return (
    <div
      data-testid={`sidebar-version-remote-host-${environment.environmentId}`}
      className={cn(
        "mt-2 rounded-lg border p-2.5",
        isActive ? "border-info/30 bg-info/8" : "border-border/60 bg-muted/35",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="relative flex size-3.5 shrink-0 items-center justify-center text-muted-foreground">
            <EnvironmentMachineIcon aria-hidden kind={machineKind} className="size-3.5" />
            <span className="absolute -right-0.5 -bottom-0.5">
              <ConnectionStatusDot
                dotClassName={connectionPhaseDotClassName(environment.connection.phase)}
                pingClassName={connectionPhasePingClassName(environment.connection.phase)}
              />
            </span>
          </span>
          <span className="truncate text-xs font-medium text-foreground">{environment.label}</span>
          <span className="shrink-0 rounded-full bg-info/15 px-1.5 py-0.5 text-3xs leading-none font-semibold text-info-foreground">
            <T>Remote</T>
          </span>
          {isActive ? (
            <span className="shrink-0 rounded-full bg-foreground/8 px-1.5 py-0.5 text-3xs leading-none font-medium text-muted-foreground">
              <T>Active</T>
            </span>
          ) : null}
        </div>
        {serverVersion ? (
          <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
            v{serverVersion}
          </span>
        ) : null}
      </div>

      <div className="mt-1.5 flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2 text-2xs">
          <span
            className={cn(
              "min-w-0 truncate",
              versionMismatch !== null || isUnsupported
                ? "font-medium text-warning-foreground"
                : "text-muted-foreground",
            )}
          >
            {isUpdating ? (
              <span className="inline-flex items-center gap-1.5 text-info-foreground">
                <Spinner size="xs" />
                <span>{statusText}</span>
              </span>
            ) : (
              statusText
            )}
          </span>
          {versionMismatch && serverVersion ? (
            <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
              v{serverVersion} → v{normalizeVersionString(versionMismatch.clientVersion)}
            </span>
          ) : null}
        </div>

        {!isUpdating && isUnsupported && environment.entry.serverUpdateRequired === true ? (
          <OutdatedServerUpdateAction
            environmentId={environment.environmentId}
            serverLabel={environment.label}
            fromVersion={undefined}
            targetVersion={APP_VERSION}
            label={gt("Update remote host")}
          />
        ) : !isUpdating && canSelfUpdate && versionMismatch ? (
          <ServerUpdateAction
            environmentId={environment.environmentId}
            serverLabel={environment.label}
            selfUpdate={selfUpdate}
            installation={environment.serverConfig?.environment.capabilities.serverInstallation}
            desktopAppUpdate={desktopAppUpdate}
            targetVersion={versionMismatch.clientVersion}
            label={gt("Update remote host")}
            variant="default"
            size="xs"
            className="w-full"
          />
        ) : !isUpdating && (versionMismatch !== null || isUnsupported) ? (
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <span className="text-2xs text-muted-foreground">
              <T>Update Botvis on this remote computer.</T>
            </span>
            <button
              type="button"
              onClick={onOpenConnections}
              className="shrink-0 cursor-pointer text-2xs font-medium text-foreground underline-offset-2 hover:underline"
            >
              <T>Connections</T>
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export const SidebarVersionBadge = memo(function SidebarVersionBadge({
  onBackdrop = false,
  showInbox = true,
}: {
  readonly onBackdrop?: boolean;
  readonly showInbox?: boolean;
}) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const updates = useSidebarUpdates();
  const { environments } = useEnvironments();
  const localEnvironmentId = useAtomValue(localEnvironmentIdAtom);
  const activeHostId = useResolvedActiveHostEnvironmentId();
  const isRemoteHostActive = useIsRemoteHostActive();
  const hasRemoteHosts = useHasRemoteHosts();
  const [open, setOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  const hasDesktopBridge = Boolean(bridge);
  const { state, action, everything, run, pending } = updates;

  const remoteEnvironments = environments.filter(
    (environment) =>
      environment.entry.enabled &&
      !isLocalHostEnvironment({
        environmentId: environment.environmentId,
        localEnvironmentId,
        target: environment.entry.target,
      }),
  );
  const activeRemoteEnvironment = isRemoteHostActive
    ? (remoteEnvironments.find((environment) => environment.environmentId === activeHostId) ?? null)
    : null;
  const outdatedRemoteEnvironmentIds = new Set(
    remoteEnvironments
      .filter(
        (environment) =>
          environment.connection.phase === "unsupported" ||
          resolveServerConfigVersionMismatch(environment.serverConfig) !== null,
      )
      .map((environment) => environment.environmentId),
  );
  for (const server of updates.servers) {
    outdatedRemoteEnvironmentIds.add(server.environmentId);
  }
  const displayedRemoteEnvironments: ReadonlyArray<EnvironmentPresentation> = [
    ...(activeRemoteEnvironment ? [activeRemoteEnvironment] : []),
    ...remoteEnvironments.filter(
      (environment) =>
        environment.environmentId !== activeRemoteEnvironment?.environmentId &&
        outdatedRemoteEnvironmentIds.has(environment.environmentId),
    ),
  ];
  const remoteServerUpdateCount = outdatedRemoteEnvironmentIds.size;

  const presentation = resolveVersionBadgePresentation({
    currentVersion: APP_VERSION,
    state,
    action,
    hasOtherUpdates: everything.hasUpdates,
    otherUpdateCount: everything.rows.length,
    running: run !== null,
    checking: pending,
    isRemoteHostActive,
    hasRemoteHosts,
    remoteServerUpdateCount,
    providerUpdateCount: updates.providers.length,
  });

  const localClientLabel = resolveLocalClientLabel(
    {
      hasDesktopBridge,
      platform: typeof navigator === "undefined" ? undefined : navigator.platform,
      userAgent: typeof navigator === "undefined" ? undefined : navigator.userAgent,
    },
    resolveMessage,
  );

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

  const { copyToClipboard: copyDownloadUrl, isCopied: isDownloadUrlCopied } =
    useCopyToClipboard<void>({
      target: {
        target: "download-url",
        unavailableMessage: msg("Clipboard API is unavailable while copying download link."),
        failureMessage: msg("Failed to copy download link to the clipboard."),
      },
      onError: (error) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Could not copy download link"),
            description: error.message,
          }),
        );
      },
    });

  const ota = desktopOTA(state);
  const localCardVersion =
    !ota && presentation.isAppUpdate && presentation.targetVersion
      ? presentation.nativeVersion
      : presentation.fullVersion;
  const canCheck = hasDesktopBridge && canCheckForUpdate(state);
  const manualDownloadUrl = getDesktopUpdateManualDownloadUrl(state);
  const isDownloadFailed =
    state?.errorContext === "download" &&
    (state.status === "error" || state.status === "available");
  const isTrackMismatch =
    state?.status === "up-to-date" &&
    desktopUpdateChannelOf(state.currentVersion) !== state.channel;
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

  const openConnectionsSettings = () => {
    setOpen(false);
    if (isMobile) setOpenMobile(false);
    void navigate({ to: "/settings/connections" });
  };

  const badgeActionLabel =
    presentation.tone === "ready"
      ? presentation.showTargetDistinction
        ? gt("Restart client")
        : gt("Restart")
      : presentation.tone === "available"
        ? presentation.updateScope === "both"
          ? gt("Updates")
          : presentation.updateScope === "remote-host"
            ? gt("Remote update")
            : presentation.updateScope === "local-client" && presentation.showTargetDistinction
              ? gt("Client update")
              : gt("Update")
        : null;

  const triggerAriaLabel =
    presentation.tone === "ready"
      ? presentation.showTargetDistinction
        ? gt("{client} {version}, client update ready to install", {
            client: localClientLabel,
            version: presentation.compactVersion,
          })
        : gt("Botvis {version}, update ready to install", { version: presentation.compactVersion })
      : presentation.tone === "available"
        ? presentation.updateScope === "remote-host"
          ? gt("Botvis {version}, remote host update available", {
              version: presentation.compactVersion,
            })
          : presentation.updateScope === "both"
            ? gt("Botvis {version}, client and remote host updates available", {
                version: presentation.compactVersion,
              })
            : presentation.showTargetDistinction && presentation.isAppUpdate
              ? gt("{client} {version}, client update available", {
                  client: localClientLabel,
                  version: presentation.compactVersion,
                })
              : gt("Botvis {version}, update available", { version: presentation.compactVersion })
        : presentation.tone === "downloading"
          ? gt("Botvis {version}, downloading update", { version: presentation.compactVersion })
          : gt("Botvis {version}", { version: presentation.compactVersion });

  return (
    <>
      <div className="pointer-events-auto inline-flex h-5 max-w-full min-w-0 items-center gap-1.5 [-webkit-app-region:no-drag] group-data-[sidebar-compact=true]/sidebar-wrapper:hidden">
        <T3Wordmark aria-hidden className="size-5 shrink-0 rounded-md" />
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            render={
              <button
                type="button"
                data-sidebar-version-badge=""
                data-version-badge-tone={presentation.tone}
                aria-label={triggerAriaLabel}
                className={cn(
                  "inline-flex h-5 max-w-full min-w-0 shrink cursor-pointer items-center gap-1 overflow-hidden rounded-full border px-1.5 text-2xs leading-none font-medium transition-colors outline-none",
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

            <span className="min-w-0 truncate font-mono whitespace-nowrap tabular-nums tracking-tight">
              {presentation.compactVersion}
            </span>

            {badgeActionLabel !== null ? (
              <>
                <span aria-hidden className="opacity-45">
                  ·
                </span>
                <span className="shrink-0">{badgeActionLabel}</span>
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
              {presentation.showTargetDistinction ? (
                <div
                  data-testid="sidebar-version-local-client-scope"
                  className="mb-2 flex items-center justify-between gap-2 border-b border-border/50 pb-1.5"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <LaptopIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate text-2xs font-semibold text-foreground">
                      {localClientLabel}
                    </span>
                    <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-3xs leading-none font-medium text-muted-foreground">
                      <T>Local</T>
                    </span>
                  </div>
                  <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                    v{localCardVersion}
                  </span>
                </div>
              ) : null}
              {ota ? (
                <div className="flex flex-col gap-2">
                  <div role="status" className="space-y-1">
                    <p className="text-xs font-medium leading-5">
                      {describeDesktopOTA(ota, resolveMessage)}
                    </p>
                    {ota.phase === "waiting" ? (
                      <p className="text-2xs text-muted-foreground tabular-nums">
                        {desktopOTATaskCount(ota.runningTasks, resolveMessage)}
                      </p>
                    ) : null}
                  </div>
                  {ota.phase === "waiting" ? (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        setOpen(false);
                        void confirmDesktopOTA(ota.version);
                      }}
                    >
                      <T>Update now</T>
                    </Button>
                  ) : ota.phase === "error" ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={pending}
                      onClick={updates.checkForUpdate}
                    >
                      <T>Retry</T>
                    </Button>
                  ) : null}
                </div>
              ) : presentation.tone === "ready" ? (
                <div className="flex flex-col gap-2">
                  <div className="flex items-start gap-2">
                    <RotateCwIcon
                      aria-hidden
                      className={cn(
                        "mt-0.5 size-3.5 shrink-0 text-success-foreground",
                        state?.installing && "animate-spin",
                      )}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-foreground">
                        {state?.installing
                          ? gt("Updating…")
                          : presentation.targetVersion
                            ? presentation.showTargetDistinction
                              ? gt("Client v{version} is ready to install", {
                                  version: presentation.targetVersion,
                                })
                              : gt("v{version} is ready to install", {
                                  version: presentation.targetVersion,
                                })
                            : gt("Update is ready to install")}
                      </p>
                      <p className="mt-0.5 text-2xs leading-4 text-muted-foreground">
                        {state?.installing ? (
                          <T>Installing update… Botvis will restart automatically.</T>
                        ) : state?.installPendingIdle ? (
                          <T>Will install automatically when active tasks finish.</T>
                        ) : state?.autoInstallOnIdle !== false ? (
                          <T>Will install automatically when idle, or restart now to update.</T>
                        ) : (
                          <T>Restart the app to apply the downloaded update.</T>
                        )}
                      </p>
                    </div>
                  </div>
                  <Button
                    size="xs"
                    className="w-full"
                    disabled={pending || Boolean(state?.installing)}
                    onClick={() => {
                      setOpen(false);
                      updates.install();
                    }}
                  >
                    <RotateCwIcon
                      aria-hidden
                      className={cn("size-3.5", state?.installing && "animate-spin")}
                    />
                    {state?.installing ? (
                      <T>Updating…</T>
                    ) : presentation.showTargetDistinction ? (
                      <T>Restart to update client</T>
                    ) : (
                      <T>Restart to update</T>
                    )}
                  </Button>
                  {canCheck ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={pending}
                      onClick={updates.checkForUpdate}
                    >
                      <RefreshCwIcon aria-hidden className="size-3.5" />
                      <T>Check for updates</T>
                    </Button>
                  ) : null}
                </div>
              ) : presentation.tone === "downloading" ? (
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="truncate font-medium text-foreground">
                      {presentation.targetVersion
                        ? presentation.showTargetDistinction && presentation.isAppUpdate
                          ? gt("Downloading client v{version}…", {
                              version: presentation.targetVersion,
                            })
                          : gt("Downloading v{version}…", { version: presentation.targetVersion })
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
                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() =>
                        void openDesktopUpdateManualDownload(bridge, manualDownloadUrl)
                      }
                      className="inline-flex cursor-pointer items-center gap-1 rounded-sm text-2xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <span>
                        <T>Manual download</T>
                      </span>
                      <ArrowUpRightIcon aria-hidden className="size-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => copyDownloadUrl(manualDownloadUrl, undefined)}
                      aria-label={gt("Copy download link")}
                      className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-sm text-2xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      {isDownloadUrlCopied ? (
                        <CheckIcon aria-hidden className="size-3 text-success-foreground" />
                      ) : (
                        <CopyIcon aria-hidden className="size-3" />
                      )}
                      <span>{isDownloadUrlCopied ? <T>Copied</T> : <T>Copy link</T>}</span>
                    </button>
                  </div>
                </div>
              ) : presentation.tone === "available" && presentation.isAppUpdate ? (
                <div className="flex flex-col gap-2">
                  <div className="flex items-start gap-2">
                    {isDownloadFailed ? (
                      <AlertCircleIcon
                        aria-hidden
                        className="mt-0.5 size-3.5 shrink-0 text-warning-foreground"
                      />
                    ) : (
                      <DownloadIcon
                        aria-hidden
                        className="mt-0.5 size-3.5 shrink-0 text-info-foreground"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-foreground">
                        {isDownloadFailed ? (
                          <T>Download failed</T>
                        ) : presentation.showTargetDistinction ? (
                          <T>Client update available</T>
                        ) : (
                          <T>New version available</T>
                        )}
                      </p>
                      {presentation.targetVersion ? (
                        <p className="mt-0.5 font-mono text-2xs text-muted-foreground tabular-nums">
                          v{presentation.nativeVersion} → v{presentation.targetVersion}
                        </p>
                      ) : null}
                    </div>
                  </div>
                  {isDownloadFailed ? (
                    <p className="rounded-md border border-warning/30 bg-warning-surface/60 px-2 py-1.5 text-2xs leading-4 text-warning-foreground">
                      <T>
                        Automatic download failed. Try again or download the installer manually
                        below.
                      </T>
                      {state?.message ? (
                        <span className="mt-0.5 block line-clamp-2 text-muted-foreground">
                          {state.message}
                        </span>
                      ) : null}
                    </p>
                  ) : null}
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
                    {isDownloadFailed ? (
                      <T>Retry download</T>
                    ) : presentation.showTargetDistinction ? (
                      <T>Download client update</T>
                    ) : (
                      <T>Download update</T>
                    )}
                  </Button>
                  <div className="flex flex-col gap-1 border-t border-border/50 pt-2">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          void openDesktopUpdateManualDownload(bridge, manualDownloadUrl)
                        }
                        className="inline-flex cursor-pointer items-center gap-1 rounded-sm text-2xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      >
                        <span>
                          <T>Manual download</T>
                        </span>
                        <ArrowUpRightIcon aria-hidden className="size-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => copyDownloadUrl(manualDownloadUrl, undefined)}
                        aria-label={gt("Copy download link")}
                        className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-sm text-2xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      >
                        {isDownloadUrlCopied ? (
                          <CheckIcon aria-hidden className="size-3 text-success-foreground" />
                        ) : (
                          <CopyIcon aria-hidden className="size-3" />
                        )}
                        <span>{isDownloadUrlCopied ? <T>Copied</T> : <T>Copy link</T>}</span>
                      </button>
                    </div>
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            onClick={() =>
                              void openDesktopUpdateManualDownload(bridge, manualDownloadUrl)
                            }
                            className="w-full cursor-pointer truncate rounded-sm text-left font-mono text-2xs leading-4 text-muted-foreground/85 underline decoration-dotted underline-offset-2 transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                          >
                            {manualDownloadUrl}
                          </button>
                        }
                      />
                      <TooltipPopup side="bottom" variant="code">
                        <span className="block max-w-xs break-all">{manualDownloadUrl}</span>
                      </TooltipPopup>
                    </Tooltip>
                  </div>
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
                        {presentation.showTargetDistinction ? (
                          <T>Client update issue</T>
                        ) : (
                          <T>Update issue</T>
                        )}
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
                  <div className="flex flex-col gap-1 border-t border-border/50 pt-2">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          void openDesktopUpdateManualDownload(bridge, manualDownloadUrl)
                        }
                        className="inline-flex cursor-pointer items-center gap-1 rounded-sm text-2xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      >
                        <span>
                          <T>Manual download</T>
                        </span>
                        <ArrowUpRightIcon aria-hidden className="size-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => copyDownloadUrl(manualDownloadUrl, undefined)}
                        aria-label={gt("Copy download link")}
                        className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-sm text-2xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      >
                        {isDownloadUrlCopied ? (
                          <CheckIcon aria-hidden className="size-3 text-success-foreground" />
                        ) : (
                          <CopyIcon aria-hidden className="size-3" />
                        )}
                        <span>{isDownloadUrlCopied ? <T>Copied</T> : <T>Copy link</T>}</span>
                      </button>
                    </div>
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            onClick={() =>
                              void openDesktopUpdateManualDownload(bridge, manualDownloadUrl)
                            }
                            className="w-full cursor-pointer truncate rounded-sm text-left font-mono text-2xs leading-4 text-muted-foreground/85 underline decoration-dotted underline-offset-2 transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                          >
                            {manualDownloadUrl}
                          </button>
                        }
                      />
                      <TooltipPopup side="bottom" variant="code">
                        <span className="block max-w-xs break-all">{manualDownloadUrl}</span>
                      </TooltipPopup>
                    </Tooltip>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  <div className="flex items-start gap-2">
                    {isTrackMismatch ? (
                      <AlertCircleIcon
                        aria-hidden
                        className="mt-0.5 size-3.5 shrink-0 text-warning-foreground"
                      />
                    ) : (
                      <CheckCircle2Icon
                        aria-hidden
                        className="mt-0.5 size-3.5 shrink-0 text-success-foreground"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-foreground">
                        {presentation.tone === "checking" ? (
                          <T>Checking for updates…</T>
                        ) : isTrackMismatch ? (
                          <T>Update track</T>
                        ) : presentation.showTargetDistinction ? (
                          <T>This client is up to date</T>
                        ) : (
                          <T>You're up to date</T>
                        )}
                      </p>
                      {isTrackMismatch && state ? (
                        <p className="mt-0.5 text-2xs leading-4 text-muted-foreground">
                          {getDesktopUpdateButtonTooltip(state, resolveMessage)}
                        </p>
                      ) : checkedAtLabel ? (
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

            {displayedRemoteEnvironments.map((environment) => (
              <RemoteHostVersionCard
                key={environment.environmentId}
                environment={environment}
                isActive={environment.environmentId === activeRemoteEnvironment?.environmentId}
                localClientVersion={presentation.fullVersion}
                onOpenConnections={openConnectionsSettings}
              />
            ))}

            {updates.providers.length > 0 ? (
              <div className="mt-2 rounded-lg border border-border/60 bg-muted/35 p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-foreground">
                      {gt(
                        "{count, plural, one {# provider CLI update} other {# provider CLI updates}}",
                        { count: updates.providers.length },
                      )}
                    </p>
                    <p className="mt-0.5 text-2xs leading-4 text-muted-foreground">
                      <T>Updates are available for provider CLIs.</T>
                    </p>
                  </div>
                  {updates.runsEverything ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={pending}
                      onClick={() => {
                        setOpen(false);
                        updates.updateEverything();
                      }}
                    >
                      <T>Update all</T>
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : null}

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

        {showInbox ? <SidebarInboxButton onBackdrop={onBackdrop} size="xs" /> : null}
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
