import { useAtomValue } from "@effect/atom-react";
import { plainErrorSentence } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthSessionId,
  resolveEnvironmentMachineKind,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronsUpDownIcon,
  GlobeIcon,
  LaptopIcon,
  PlusIcon,
  SmartphoneIcon,
  Trash2Icon,
} from "lucide-react";
import { lazy, memo, Suspense, useState } from "react";

import { useSidebarCompact } from "~/adaptiveSidebar/adaptiveSidebar";
import { isDesktopLocalConnectionTarget } from "~/connection/desktopLocal";
import { cn } from "~/lib/utils";
import { selectSidebarComputer } from "~/sidebarComputers/sidebarComputerSelection";
import { setActiveHostEnvironmentId, useActiveHostEnvironmentId } from "~/state/activeHost";
import { authEnvironment } from "~/state/auth";
import {
  useEnvironmentHttpBaseUrl,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "~/state/environments";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  ConnectionStatusDot,
  connectionPhaseDotClassName,
  connectionPhasePingClassName,
} from "../ConnectionStatusDot";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { resolveRelayApiUrl } from "../settings/RemoteRelayCard.logic";

const AddEnvironmentDialog = lazy(() =>
  import("../settings/AddEnvironmentDialog").then((module) => ({
    default: module.AddEnvironmentDialog,
  })),
);
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ConnectedDeviceIcon, ConnectPhoneDialog } from "./ConnectPhoneDialog";
import {
  buildConnectedDevicesList,
  buildHostSwitcherState,
  parseGatewayConnectedDevices,
  type ConnectedDeviceItem,
  type HostSwitcherSourceEnvironment,
} from "./SidebarHostSwitcher.logic";

/**
 * Shared host-switcher state, actions, and modal dialogs used both by the optional
 * standalone sidebar trigger and the inline Host section inside More actions.
 */
export function useSidebarHostSwitcherController(options?: {
  readonly active?: boolean;
  readonly onCloseMenu?: () => void;
}) {
  const navigate = useNavigate();
  const gt = useGT();
  const m = useMessages();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const httpBaseUrl = useEnvironmentHttpBaseUrl(primaryEnvironmentId);
  const localEnvironmentId = useAtomValue(localEnvironmentIdAtom);
  const preferredHostId = useActiveHostEnvironmentId();
  const canReadAccess = useEnvironmentScope(primaryEnvironmentId, AuthAccessReadScope);
  const canWriteAccess = useEnvironmentScope(primaryEnvironmentId, AuthAccessWriteScope);

  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [addDialogError, setAddDialogError] = useState<string | null>(null);
  const [connectPhoneOpen, setConnectPhoneOpen] = useState(false);
  const [gatewayDevices, setGatewayDevices] = useState<ReadonlyArray<ConnectedDeviceItem>>([]);
  const [revokingDeviceId, setRevokingDeviceId] = useState<string | null>(null);
  const [pendingRevokeDevice, setPendingRevokeDevice] = useState<ConnectedDeviceItem | null>(null);

  const isDeviceListActive = Boolean(options?.active) || connectPhoneOpen;

  const authAccessChanges = useEnvironmentQuery(
    isDeviceListActive && canReadAccess && primaryEnvironmentId !== null
      ? authEnvironment.accessChanges({
          environmentId: primaryEnvironmentId,
          input: null,
        })
      : null,
    m,
  );
  const revokeClient = useAtomCommand(authEnvironment.revokeClient, { reportFailure: false });

  const fetchGatewayDevices = async () => {
    try {
      const response = await fetch(resolveRelayApiUrl(httpBaseUrl, "/api/botvis/v1/auth/devices"), {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if (!response.ok) {
        setGatewayDevices([]);
        return;
      }
      const data: unknown = await response.json();
      setGatewayDevices(parseGatewayConnectedDevices(data));
    } catch {
      setGatewayDevices([]);
    }
  };

  const upstreamSessions =
    authAccessChanges.data?.type === "snapshot"
      ? authAccessChanges.data.payload.clientSessions
      : [];

  const connectedDevices = buildConnectedDevicesList({
    upstreamSessions,
    gatewayDevices,
  });
  const onlineDeviceCount = connectedDevices.filter((device) => device.connected).length;

  const savedEnvironments = environments.filter(
    (environment) => environment.entry.target._tag !== "PrimaryConnectionTarget",
  );

  const sourceEnvironments: ReadonlyArray<HostSwitcherSourceEnvironment> = environments
    .filter((environment) => !isDesktopLocalConnectionTarget(environment.entry.target))
    .map((environment) => {
      const isLocal =
        environment.environmentId === localEnvironmentId ||
        environment.entry.target._tag === "PrimaryConnectionTarget";
      return {
        environmentId: environment.environmentId,
        label: environment.label || (isLocal ? gt("本机") : gt("远程电脑")),
        isLocal,
        enabled: environment.entry.enabled,
        phase: environment.connection.phase,
        displayUrl: environment.displayUrl,
        machineKind: environment.serverConfig
          ? resolveEnvironmentMachineKind(environment.serverConfig)
          : "desktop",
        serverVersion: environment.serverConfig?.environment.serverVersion ?? null,
      };
    });

  const switcher = buildHostSwitcherState({
    environments: sourceEnvironments,
    preferredHostId,
  });

  const activeHost = switcher.activeHost;
  const activeDotClass = activeHost
    ? activeHost.phase === "connected"
      ? "bg-success/70"
      : connectionPhaseDotClassName(activeHost.phase)
    : "bg-muted-foreground/40";
  const activePingClass = activeHost ? connectionPhasePingClassName(activeHost.phase) : null;

  const handleSelectHost = (
    environmentId: HostSwitcherSourceEnvironment["environmentId"],
    label: string,
    closeOverlay?: () => void,
  ) => {
    setActiveHostEnvironmentId(environmentId);
    selectSidebarComputer(environmentId);
    closeOverlay?.();
    options?.onCloseMenu?.();
    if (activeHost && activeHost.environmentId !== environmentId) {
      toastManager.add({
        type: "success",
        title: gt("已切换主操作宿主机：{label}", { label }),
      });
    }
  };

  const handleOpenAddComputer = (closeOverlay?: () => void) => {
    closeOverlay?.();
    options?.onCloseMenu?.();
    setAddDialogError(null);
    setAddDialogOpen(true);
  };

  const handleOpenConnectPhone = (closeOverlay?: () => void) => {
    closeOverlay?.();
    options?.onCloseMenu?.();
    setConnectPhoneOpen(true);
    void fetchGatewayDevices();
  };

  const handleOpenRelaySettings = (closeOverlay?: () => void) => {
    closeOverlay?.();
    options?.onCloseMenu?.();
    void navigate({ to: "/settings/access" });
  };

  const handleRevokeDevice = async (device: ConnectedDeviceItem) => {
    if (revokingDeviceId !== null) return;
    setRevokingDeviceId(device.sessionId);
    try {
      if (device.source === "upstream") {
        if (primaryEnvironmentId === null || !canWriteAccess) return;
        const result = await revokeClient({
          environmentId: primaryEnvironmentId,
          input: { sessionId: AuthSessionId.make(device.sessionId) },
        });
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt("移除设备连接失败"),
              description: plainErrorSentence(error, gt("移除该设备的连接")),
            }),
          );
          return;
        }
      } else {
        const response = await fetch(
          resolveRelayApiUrl(
            httpBaseUrl,
            `/api/botvis/v1/auth/devices/${encodeURIComponent(device.sessionId)}`,
          ),
          {
            method: "DELETE",
            headers: { Accept: "application/json" },
          },
        );
        if (!response.ok) {
          setRevokingDeviceId(null);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt("移除设备连接失败"),
              description: `HTTP ${response.status}`,
            }),
          );
          return;
        }
        await fetchGatewayDevices();
      }
      setRevokingDeviceId(null);
      toastManager.add({
        type: "success",
        title: gt("已移除设备连接：{label}", { label: device.label }),
      });
    } catch (error) {
      setRevokingDeviceId(null);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("移除设备连接失败"),
          description: error instanceof Error ? error.message : gt("请稍后重试"),
        }),
      );
    }
  };

  const handleRequestRevokeDevice = (device: ConnectedDeviceItem, closeOverlay?: () => void) => {
    if (revokingDeviceId !== null) return;
    closeOverlay?.();
    options?.onCloseMenu?.();
    setPendingRevokeDevice(device);
  };

  const handleConfirmRevokeDevice = async () => {
    if (pendingRevokeDevice === null || revokingDeviceId !== null) return;
    await handleRevokeDevice(pendingRevokeDevice);
    setPendingRevokeDevice(null);
  };

  const isConfirmingRevoke =
    pendingRevokeDevice !== null && revokingDeviceId === pendingRevokeDevice.sessionId;

  const dialogs = (
    <>
      <ConnectPhoneDialog
        open={connectPhoneOpen}
        onOpenChange={setConnectPhoneOpen}
        httpBaseUrl={httpBaseUrl}
        primaryEnvironmentId={primaryEnvironmentId}
        connectedDevices={connectedDevices}
        revokingDeviceId={revokingDeviceId}
        canRevokeUpstream={canWriteAccess}
        onRevokeDevice={(device) => handleRequestRevokeDevice(device)}
        onOpenRelaySettings={() => handleOpenRelaySettings()}
      />

      <AlertDialog
        open={pendingRevokeDevice !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !isConfirmingRevoke) {
            setPendingRevokeDevice(null);
          }
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>移除设备连接</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingRevokeDevice ? (
                <T>
                  确定要移除设备「<Var>{pendingRevokeDevice.label}</Var>
                  」的连接吗？移除后该设备将立即断开，需要重新配对才能再次访问。
                </T>
              ) : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              disabled={isConfirmingRevoke}
              render={<Button variant="outline" disabled={isConfirmingRevoke} />}
            >
              <T>取消</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={isConfirmingRevoke}
              onClick={() => void handleConfirmRevokeDevice()}
            >
              {isConfirmingRevoke ? <Spinner size="xs" /> : null}
              <T>确认移除</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>

      {addDialogOpen ? (
        <Suspense fallback={null}>
          <AddEnvironmentDialog
            open={addDialogOpen}
            routeTarget={null}
            error={addDialogError}
            savedEnvironments={savedEnvironments}
            onOpenChange={setAddDialogOpen}
            onErrorChange={setAddDialogError}
            onOpenRelaySettings={() => handleOpenRelaySettings()}
            showTrigger={false}
          />
        </Suspense>
      ) : null}
    </>
  );

  return {
    switcher,
    activeHost,
    activeDotClass,
    activePingClass,
    connectedDevices,
    onlineDeviceCount,
    revokingDeviceId,
    canWriteAccess,
    fetchGatewayDevices,
    handleSelectHost,
    handleOpenAddComputer,
    handleOpenConnectPhone,
    handleOpenRelaySettings,
    handleRequestRevokeDevice,
    dialogs,
  };
}

export type SidebarHostSwitcherController = ReturnType<typeof useSidebarHostSwitcherController>;

function HostSwitcherPanelContent({
  controller,
  closeOverlay,
}: {
  readonly controller: SidebarHostSwitcherController;
  readonly closeOverlay: () => void;
}) {
  const gt = useGT();
  const {
    switcher,
    connectedDevices,
    onlineDeviceCount,
    revokingDeviceId,
    canWriteAccess,
    handleSelectHost,
    handleOpenConnectPhone,
    handleOpenAddComputer,
    handleOpenRelaySettings,
    handleRequestRevokeDevice,
  } = controller;

  return (
    <>
      <div className="space-y-0.5">
        {switcher.hosts.length > 0 ? (
          switcher.hosts.map((host) => (
            <button
              key={host.environmentId}
              type="button"
              disabled={!host.enabled}
              onClick={() => handleSelectHost(host.environmentId, host.label, closeOverlay)}
              className={cn(
                "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
                host.active
                  ? "bg-accent/70 text-foreground"
                  : "text-foreground/90 hover:bg-muted/60",
              )}
            >
              <EnvironmentMachineIcon
                aria-hidden
                kind={host.machineKind}
                className="size-3.5 shrink-0 text-muted-foreground"
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate font-medium">{host.label}</span>
                  <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-3xs text-muted-foreground">
                    {host.isLocal ? gt("本机") : gt("远程")}
                  </span>
                </div>
                <div className="mt-0.5 flex items-center gap-1.5 text-2xs text-muted-foreground">
                  <ConnectionStatusDot
                    dotClassName={connectionPhaseDotClassName(host.phase)}
                    pingClassName={connectionPhasePingClassName(host.phase)}
                  />
                  <span>{host.statusLabel}</span>
                  {host.serverVersion ? (
                    <>
                      <span aria-hidden>·</span>
                      <span className="font-mono tabular-nums">
                        v{host.serverVersion.replace(/^[vV]/u, "")}
                      </span>
                    </>
                  ) : null}
                </div>
              </div>
              {host.active ? <CheckIcon className="size-3.5 shrink-0 text-primary" /> : null}
            </button>
          ))
        ) : (
          <div className="flex items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground">
            <LaptopIcon aria-hidden className="size-3.5 shrink-0" />
            <span>
              <T>本机（当前宿主机）</T>
            </span>
          </div>
        )}
      </div>

      {connectedDevices.length > 0 ? (
        <div className="mt-2 border-t border-border/60 pt-2">
          <div className="flex items-center justify-between px-1 pb-1.5">
            <span className="text-2xs font-semibold tracking-wide text-muted-foreground">
              <T>已连接设备</T>
            </span>
            <span className="text-2xs text-muted-foreground">
              {onlineDeviceCount > 0
                ? gt("{count} 台在线", { count: onlineDeviceCount })
                : gt("{count} 台已配对", { count: connectedDevices.length })}
            </span>
          </div>
          <div className="max-h-40 space-y-0.5 overflow-y-auto">
            {connectedDevices.map((device) => {
              const isRevoking = revokingDeviceId === device.sessionId;
              const canDeleteDevice = device.source === "gateway" || canWriteAccess;
              return (
                <div
                  key={device.sessionId}
                  data-testid="sidebar-host-switcher-connected-device"
                  className="group flex items-center gap-2 rounded-md px-2 py-1.5 text-xs text-foreground/90 transition-colors hover:bg-muted/60"
                >
                  <ConnectedDeviceIcon
                    deviceType={device.deviceType}
                    className="size-3.5 shrink-0 text-muted-foreground"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{device.label}</div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-2xs text-muted-foreground">
                      <ConnectionStatusDot
                        dotClassName={device.connected ? "bg-success" : "bg-muted-foreground/40"}
                        pingClassName={device.connected ? "bg-success/60 duration-2000" : null}
                      />
                      <span>{device.statusLabel}</span>
                      {device.detail ? (
                        <>
                          <span aria-hidden>·</span>
                          <span className="truncate">{device.detail}</span>
                        </>
                      ) : null}
                    </div>
                  </div>
                  {canDeleteDevice ? (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            disabled={isRevoking}
                            aria-label={gt("移除设备 {label}", { label: device.label })}
                            onClick={() => handleRequestRevokeDevice(device, closeOverlay)}
                            className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground/80 transition-colors outline-none hover:bg-destructive/10 hover:text-destructive focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                          />
                        }
                      >
                        {isRevoking ? (
                          <Spinner size="xs" />
                        ) : (
                          <Trash2Icon aria-hidden className="size-3.5" />
                        )}
                      </TooltipTrigger>
                      <TooltipPopup side="right">
                        <T>移除此设备连接</T>
                      </TooltipPopup>
                    </Tooltip>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      <div className="mt-2 space-y-0.5 border-t border-border/60 pt-1.5">
        <button
          type="button"
          data-testid="sidebar-host-switcher-connect-phone"
          onClick={() => handleOpenConnectPhone(closeOverlay)}
          className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs font-medium text-foreground transition-colors outline-none hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <SmartphoneIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">
            <T>连接手机…</T>
          </span>
        </button>
        <button
          type="button"
          data-testid="sidebar-host-switcher-add-computer"
          onClick={() => handleOpenAddComputer(closeOverlay)}
          className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs font-medium text-foreground transition-colors outline-none hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <PlusIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">
            <T>连接另一台电脑…</T>
          </span>
        </button>
        <button
          type="button"
          onClick={() => handleOpenRelaySettings(closeOverlay)}
          className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs text-muted-foreground transition-colors outline-none hover:bg-muted/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <GlobeIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">
            <T>公网中继与扫码绑定…</T>
          </span>
        </button>
      </div>
    </>
  );
}

/**
 * Collapsible Host & Connected Devices section embedded inside More actions.
 */
export function SidebarHostMenuSection({
  controller,
  onCloseMenu,
}: {
  readonly controller: SidebarHostSwitcherController;
  readonly onCloseMenu: () => void;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const { switcher, activeHost, activeDotClass, activePingClass, fetchGatewayDevices } = controller;

  const hostLabel = activeHost
    ? activeHost.isLocal && !switcher.hasMultipleHosts
      ? gt("本机")
      : activeHost.label
    : gt("本机");
  const statusSummary = switcher.hasMultipleHosts
    ? gt("{online}/{total} 在线", { online: switcher.onlineCount, total: switcher.totalCount })
    : (activeHost?.statusLabel ?? gt("已连接"));

  return (
    <div data-testid="sidebar-more-environments" className="flex flex-col">
      <button
        type="button"
        aria-expanded={expanded}
        data-track="sidebar.more.environments"
        onClick={() => {
          setExpanded((prev) => {
            const next = !prev;
            if (next) void fetchGatewayDevices();
            return next;
          });
        }}
        className="flex h-7.5 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs font-medium text-foreground transition-colors outline-none hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="relative flex size-3.5 shrink-0 items-center justify-center text-muted-foreground">
          {activeHost ? (
            <EnvironmentMachineIcon
              aria-hidden
              kind={activeHost.machineKind}
              className="size-3.5"
            />
          ) : (
            <LaptopIcon aria-hidden className="size-3.5" />
          )}
          <span
            aria-hidden
            className={cn(
              "absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full ring-2 ring-popover",
              activeDotClass,
              activePingClass && "motion-safe:animate-pulse",
            )}
          />
        </span>
        <span className="min-w-0 flex-1 truncate">{hostLabel}</span>
        <span className="shrink-0 font-mono text-3xs text-muted-foreground tabular-nums">
          {statusSummary}
        </span>
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-muted-foreground/75 transition-transform",
            expanded && "rotate-180",
          )}
        />
      </button>

      {expanded ? (
        <div className="mt-1 mb-1 rounded-lg border border-border/60 bg-muted/25 p-1.5">
          <HostSwitcherPanelContent controller={controller} closeOverlay={onCloseMenu} />
        </div>
      ) : null}
    </div>
  );
}

/**
 * Host switcher pinned above the sidebar footer (opt-in when enabled in Settings).
 * Switches hosts, shows connected devices with revoke controls, and opens phone QR pairing.
 */
export const SidebarHostSwitcher = memo(function SidebarHostSwitcher({
  inlineCompact = false,
}: {
  readonly inlineCompact?: boolean;
} = {}) {
  const gt = useGT();
  const compact = useSidebarCompact();
  const [popoverOpen, setPopoverOpen] = useState(false);
  const controller = useSidebarHostSwitcherController({
    active: popoverOpen,
  });
  const { switcher, activeHost, activeDotClass, activePingClass, fetchGatewayDevices } = controller;
  const isRemoteActive = activeHost !== null && !activeHost.isLocal;
  const isRemoteHealthy = isRemoteActive && activeHost.phase === "connected";

  const handlePopoverOpenChange = (nextOpen: boolean) => {
    setPopoverOpen(nextOpen);
    if (nextOpen) {
      void fetchGatewayDevices();
    }
  };

  const remoteTriggerClassName = isRemoteActive
    ? isRemoteHealthy
      ? "border border-info/35 bg-info/10 text-sidebar-foreground hover:border-info/50 hover:bg-info/15 data-[popup-open]:border-info/50 data-[popup-open]:bg-info/15"
      : "border border-warning/35 bg-warning-surface text-warning-foreground hover:border-warning/50 data-[popup-open]:border-warning/50"
    : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground data-[popup-open]:bg-sidebar-row-hover data-[popup-open]:text-sidebar-foreground";

  const remoteBadgeClassName = isRemoteHealthy
    ? "bg-info/15 text-info-foreground"
    : "bg-warning/15 text-warning-foreground";

  return (
    <div
      data-sidebar-host-switcher=""
      data-remote-host-active={isRemoteActive ? "true" : undefined}
      className="shrink-0"
    >
      <Popover open={popoverOpen} onOpenChange={handlePopoverOpenChange}>
        {/* Full-width or compact-inline sidebar trigger */}
        <div data-sidebar-host-switcher-full="">
          {inlineCompact ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <PopoverTrigger
                    render={
                      <button
                        type="button"
                        data-testid="sidebar-host-switcher-trigger"
                        data-track="sidebar.host_switcher"
                        aria-label={
                          isRemoteActive
                            ? gt("Current remote host: {label}", { label: activeHost.label })
                            : gt("切换宿主机")
                        }
                        className={cn(
                          "flex h-7 max-w-32 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          remoteTriggerClassName,
                        )}
                      />
                    }
                  >
                    <span className="relative flex size-3.5 shrink-0 items-center justify-center opacity-85">
                      {activeHost ? (
                        <EnvironmentMachineIcon
                          aria-hidden
                          kind={activeHost.machineKind}
                          className="size-3.5"
                        />
                      ) : (
                        <LaptopIcon aria-hidden className="size-3.5" />
                      )}
                      <span
                        aria-hidden
                        className={cn(
                          "absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full ring-2 ring-sidebar",
                          activeDotClass,
                          activePingClass && "motion-safe:animate-pulse",
                        )}
                      />
                    </span>
                    <span className="truncate text-xs font-medium">
                      {isRemoteActive
                        ? activeHost.label
                        : switcher.hasMultipleHosts
                          ? `${switcher.onlineCount}/${switcher.totalCount}`
                          : gt("本机")}
                    </span>
                    {isRemoteActive ? (
                      <span
                        className={cn(
                          "shrink-0 rounded-full px-1 py-0.5 text-3xs leading-none font-semibold",
                          remoteBadgeClassName,
                        )}
                      >
                        <T>Remote</T>
                      </span>
                    ) : null}
                    <ChevronsUpDownIcon aria-hidden className="size-3 shrink-0 opacity-55" />
                  </PopoverTrigger>
                }
              />
              <TooltipPopup side="top">
                {isRemoteActive
                  ? gt("Running on remote host: {label}", { label: activeHost.label })
                  : activeHost
                    ? activeHost.isLocal && !switcher.hasMultipleHosts
                      ? gt("本机 · {label}", { label: activeHost.label })
                      : gt("宿主机：{label}", { label: activeHost.label })
                    : gt("本机（当前宿主机）")}
              </TooltipPopup>
            </Tooltip>
          ) : (
            <Tooltip>
              <TooltipTrigger
                render={
                  <PopoverTrigger
                    render={
                      <button
                        type="button"
                        data-testid="sidebar-host-switcher-trigger"
                        data-track="sidebar.host_switcher"
                        aria-label={
                          isRemoteActive
                            ? gt("Current remote host: {label}", { label: activeHost.label })
                            : gt("切换宿主机")
                        }
                        className={cn(
                          "flex h-7.5 w-full cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          remoteTriggerClassName,
                        )}
                      />
                    }
                  >
                    <span className="relative flex size-3.5 shrink-0 items-center justify-center opacity-85">
                      {activeHost ? (
                        <EnvironmentMachineIcon
                          aria-hidden
                          kind={activeHost.machineKind}
                          className="size-3.5"
                        />
                      ) : (
                        <LaptopIcon aria-hidden className="size-3.5" />
                      )}
                      <span
                        aria-hidden
                        className={cn(
                          "absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full ring-2 ring-sidebar",
                          activeDotClass,
                          activePingClass && "motion-safe:animate-pulse",
                        )}
                      />
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium">
                      {activeHost
                        ? activeHost.isLocal && !switcher.hasMultipleHosts
                          ? gt("本机 · {label}", { label: activeHost.label })
                          : activeHost.label
                        : gt("本机（当前宿主机）")}
                    </span>
                    {isRemoteActive ? (
                      <span
                        data-testid="sidebar-host-switcher-remote-badge"
                        className={cn(
                          "shrink-0 rounded-full px-1.5 py-0.5 text-3xs leading-none font-semibold",
                          remoteBadgeClassName,
                        )}
                      >
                        <T>Remote</T>
                      </span>
                    ) : switcher.hasMultipleHosts ? (
                      <span className="shrink-0 font-mono text-3xs opacity-80 tabular-nums">
                        {switcher.onlineCount}/{switcher.totalCount}
                      </span>
                    ) : null}
                    <ChevronsUpDownIcon aria-hidden className="size-3 shrink-0 opacity-55" />
                  </PopoverTrigger>
                }
              />
              <TooltipPopup side="top">
                {isRemoteActive
                  ? gt("Running on remote host: {label}. Click to switch.", {
                      label: activeHost.label,
                    })
                  : activeHost
                    ? gt("宿主机：{label}", { label: activeHost.label })
                    : gt("本机（当前宿主机）")}
              </TooltipPopup>
            </Tooltip>
          )}
        </div>

        {/* Compact icon-rail trigger */}
        <div data-sidebar-host-switcher-compact="" className="hidden w-full">
          <Tooltip>
            <TooltipTrigger
              render={
                <PopoverTrigger
                  render={
                    <button
                      type="button"
                      aria-label={
                        isRemoteActive
                          ? gt("Current remote host: {label}", { label: activeHost.label })
                          : gt("切换宿主机")
                      }
                      className={cn(
                        "flex h-7.5 w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg px-1.5 text-2xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        remoteTriggerClassName,
                      )}
                    />
                  }
                >
                  <span className="relative flex size-3.5 shrink-0 items-center justify-center">
                    {activeHost ? (
                      <EnvironmentMachineIcon
                        aria-hidden
                        kind={activeHost.machineKind}
                        className="size-3.5 shrink-0"
                      />
                    ) : (
                      <LaptopIcon aria-hidden className="size-3.5 shrink-0" />
                    )}
                    <span
                      aria-hidden
                      className={cn(
                        "absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full ring-2 ring-sidebar",
                        activeDotClass,
                        activePingClass && "motion-safe:animate-pulse",
                      )}
                    />
                  </span>
                  {isRemoteActive ? (
                    <span className="truncate text-2xs font-semibold">
                      <T>Remote</T>
                    </span>
                  ) : switcher.hasMultipleHosts ? (
                    <span className="truncate font-mono text-3xs tabular-nums">
                      {switcher.onlineCount}/{switcher.totalCount}
                    </span>
                  ) : (
                    <span className="truncate text-2xs">
                      {activeHost?.isLocal !== false ? gt("本机") : activeHost.label}
                    </span>
                  )}
                </PopoverTrigger>
              }
            />
            <TooltipPopup side="right">
              {isRemoteActive
                ? gt("Running on remote host: {label}", { label: activeHost.label })
                : activeHost
                  ? gt("宿主机：{label}", { label: activeHost.label })
                  : gt("切换宿主机")}
            </TooltipPopup>
          </Tooltip>
        </div>

        <PopoverPopup
          side={compact ? "right" : "top"}
          align={compact || inlineCompact ? "end" : "start"}
          padding="compact"
          width="sm"
          className="w-64"
        >
          <div className="flex items-center justify-between px-1 pb-1.5">
            <span className="text-2xs font-semibold tracking-wide text-muted-foreground">
              {isRemoteActive
                ? gt("Remote host active")
                : switcher.hasMultipleHosts
                  ? gt("切换宿主机")
                  : gt("当前宿主机")}
            </span>
            {switcher.hasMultipleHosts ? (
              <span className="text-2xs text-muted-foreground">
                <T>
                  <Var>{switcher.onlineCount}</Var> 台在线
                </T>
              </span>
            ) : null}
          </div>

          {isRemoteActive ? (
            <div className="mb-1.5 rounded-md border border-info/30 bg-info/8 px-2 py-1.5 text-2xs leading-4 text-muted-foreground">
              {gt("You are currently operating on remote host {label}, not this local computer.", {
                label: activeHost.label,
              })}
            </div>
          ) : null}

          <HostSwitcherPanelContent
            controller={controller}
            closeOverlay={() => setPopoverOpen(false)}
          />
        </PopoverPopup>
      </Popover>

      {controller.dialogs}
    </div>
  );
});
