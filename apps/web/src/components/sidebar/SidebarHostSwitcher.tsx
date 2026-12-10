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
  ChevronsUpDownIcon,
  GlobeIcon,
  LaptopIcon,
  PlusIcon,
  SmartphoneIcon,
  Trash2Icon,
} from "lucide-react";
import { memo, useState } from "react";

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
import { AddEnvironmentDialog } from "../settings/AddEnvironmentDialog";
import { resolveRelayApiUrl } from "../settings/RemoteRelayCard.logic";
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
 * Host switcher pinned above the sidebar footer.
 * Switches hosts, shows connected devices with revoke controls, and opens phone QR pairing.
 */
export const SidebarHostSwitcher = memo(function SidebarHostSwitcher() {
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

  const [popoverOpen, setPopoverOpen] = useState(false);
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [addDialogError, setAddDialogError] = useState<string | null>(null);
  const [connectPhoneOpen, setConnectPhoneOpen] = useState(false);
  const [gatewayDevices, setGatewayDevices] = useState<ReadonlyArray<ConnectedDeviceItem>>([]);
  const [revokingDeviceId, setRevokingDeviceId] = useState<string | null>(null);
  const [pendingRevokeDevice, setPendingRevokeDevice] = useState<ConnectedDeviceItem | null>(null);

  const isDeviceListActive = popoverOpen || connectPhoneOpen;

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

  const handlePopoverOpenChange = (nextOpen: boolean) => {
    setPopoverOpen(nextOpen);
    if (nextOpen) {
      void fetchGatewayDevices();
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
      };
    });

  const switcher = buildHostSwitcherState({
    environments: sourceEnvironments,
    preferredHostId,
  });

  const activeHost = switcher.activeHost;
  const activeDotClass = activeHost
    ? connectionPhaseDotClassName(activeHost.phase)
    : "bg-muted-foreground/40";
  const activePingClass = activeHost ? connectionPhasePingClassName(activeHost.phase) : null;

  const handleSelectHost = (
    environmentId: HostSwitcherSourceEnvironment["environmentId"],
    label: string,
  ) => {
    setActiveHostEnvironmentId(environmentId);
    selectSidebarComputer(environmentId);
    setPopoverOpen(false);
    if (activeHost && activeHost.environmentId !== environmentId) {
      toastManager.add({
        type: "success",
        title: gt("已切换主操作宿主机：{label}", { label }),
      });
    }
  };

  const handleOpenAddComputer = () => {
    setPopoverOpen(false);
    setAddDialogError(null);
    setAddDialogOpen(true);
  };

  const handleOpenConnectPhone = () => {
    setPopoverOpen(false);
    setConnectPhoneOpen(true);
    void fetchGatewayDevices();
  };

  const handleOpenRelaySettings = () => {
    setPopoverOpen(false);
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
          throw new Error(`HTTP ${response.status}`);
        }
        await fetchGatewayDevices();
      }
      toastManager.add({
        type: "success",
        title: gt("已移除设备连接：{label}", { label: device.label }),
      });
    } catch (error) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("移除设备连接失败"),
          description: error instanceof Error ? error.message : gt("请稍后重试"),
        }),
      );
    } finally {
      setRevokingDeviceId(null);
    }
  };

  const handleRequestRevokeDevice = (
    device: ConnectedDeviceItem,
    options?: { readonly closePopover?: boolean },
  ) => {
    if (revokingDeviceId !== null) return;
    if (options?.closePopover) {
      setPopoverOpen(false);
    }
    setPendingRevokeDevice(device);
  };

  const handleConfirmRevokeDevice = async () => {
    if (pendingRevokeDevice === null || revokingDeviceId !== null) return;
    await handleRevokeDevice(pendingRevokeDevice);
    setPendingRevokeDevice(null);
  };

  const isConfirmingRevoke =
    pendingRevokeDevice !== null && revokingDeviceId === pendingRevokeDevice.sessionId;

  return (
    <div data-sidebar-host-switcher="" className="shrink-0">
      <Popover open={popoverOpen} onOpenChange={handlePopoverOpenChange}>
        {/* Full-width sidebar trigger */}
        <div data-sidebar-host-switcher-full="">
          <PopoverTrigger
            render={
              <button
                type="button"
                data-testid="sidebar-host-switcher-trigger"
                data-track="sidebar.host_switcher"
                aria-label={gt("切换宿主机")}
                className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-md border border-sidebar-border/70 bg-sidebar-row-hover/30 px-2 text-left text-xs transition-colors outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />
            }
          >
            <span className="relative flex size-4 shrink-0 items-center justify-center text-sidebar-muted-foreground">
              {activeHost ? (
                <EnvironmentMachineIcon
                  aria-hidden
                  kind={activeHost.machineKind}
                  className="size-3.5"
                />
              ) : (
                <LaptopIcon aria-hidden className="size-3.5" />
              )}
            </span>
            <ConnectionStatusDot dotClassName={activeDotClass} pingClassName={activePingClass} />
            <span className="min-w-0 flex-1 truncate font-medium text-sidebar-foreground">
              {activeHost
                ? activeHost.isLocal && !switcher.hasMultipleHosts
                  ? gt("本机 · {label}", { label: activeHost.label })
                  : activeHost.label
                : gt("本机（当前宿主机）")}
            </span>
            {switcher.hasMultipleHosts ? (
              <span className="shrink-0 rounded-full bg-sidebar-row-hover px-1.5 py-0.5 font-mono text-3xs text-sidebar-muted-foreground tabular-nums">
                {switcher.onlineCount}/{switcher.totalCount}
              </span>
            ) : null}
            <ChevronsUpDownIcon
              aria-hidden
              className="size-3 shrink-0 text-sidebar-muted-foreground/75"
            />
          </PopoverTrigger>
        </div>

        {/* Compact icon-rail trigger */}
        <div data-sidebar-host-switcher-compact="" className="hidden justify-center">
          <Tooltip>
            <TooltipTrigger
              render={
                <PopoverTrigger
                  render={
                    <button
                      type="button"
                      aria-label={gt("切换宿主机")}
                      className="relative flex size-10 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground transition-colors outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    />
                  }
                >
                  {activeHost ? (
                    <EnvironmentMachineIcon
                      aria-hidden
                      kind={activeHost.machineKind}
                      className="size-4"
                    />
                  ) : (
                    <LaptopIcon aria-hidden className="size-4" />
                  )}
                  <span
                    className={cn(
                      "absolute right-1.5 bottom-1.5 size-2 rounded-full ring-2 ring-sidebar",
                      activeDotClass,
                    )}
                  />
                </PopoverTrigger>
              }
            />
            <TooltipPopup side="right">
              {activeHost ? gt("宿主机：{label}", { label: activeHost.label }) : gt("切换宿主机")}
            </TooltipPopup>
          </Tooltip>
        </div>

        <PopoverPopup side="top" align="start" padding="compact" width="sm" className="w-64">
          <div className="flex items-center justify-between px-1 pb-1.5">
            <span className="text-2xs font-semibold tracking-wide text-muted-foreground">
              {switcher.hasMultipleHosts ? gt("切换宿主机") : gt("当前宿主机")}
            </span>
            {switcher.hasMultipleHosts ? (
              <span className="text-2xs text-muted-foreground">
                <T>
                  <Var>{switcher.onlineCount}</Var> 台在线
                </T>
              </span>
            ) : null}
          </div>

          <div className="space-y-0.5">
            {switcher.hosts.length > 0 ? (
              switcher.hosts.map((host) => (
                <button
                  key={host.environmentId}
                  type="button"
                  disabled={!host.enabled}
                  onClick={() => handleSelectHost(host.environmentId, host.label)}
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
                            dotClassName={
                              device.connected ? "bg-success" : "bg-muted-foreground/40"
                            }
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
                                onClick={() =>
                                  handleRequestRevokeDevice(device, { closePopover: true })
                                }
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
              onClick={handleOpenConnectPhone}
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
              onClick={handleOpenAddComputer}
              className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs font-medium text-foreground transition-colors outline-none hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <PlusIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">
                <T>连接另一台电脑…</T>
              </span>
            </button>
            <button
              type="button"
              onClick={handleOpenRelaySettings}
              className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs text-muted-foreground transition-colors outline-none hover:bg-muted/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <GlobeIcon aria-hidden className="size-3.5 shrink-0" />
              <span className="truncate">
                <T>公网中继与扫码绑定…</T>
              </span>
            </button>
          </div>
        </PopoverPopup>
      </Popover>

      <ConnectPhoneDialog
        open={connectPhoneOpen}
        onOpenChange={setConnectPhoneOpen}
        httpBaseUrl={httpBaseUrl}
        primaryEnvironmentId={primaryEnvironmentId}
        connectedDevices={connectedDevices}
        revokingDeviceId={revokingDeviceId}
        canRevokeUpstream={canWriteAccess}
        onRevokeDevice={(device) => handleRequestRevokeDevice(device)}
        onOpenRelaySettings={handleOpenRelaySettings}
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

      <AddEnvironmentDialog
        open={addDialogOpen}
        routeTarget={null}
        error={addDialogError}
        savedEnvironments={savedEnvironments}
        onOpenChange={setAddDialogOpen}
        onErrorChange={setAddDialogError}
        onOpenRelaySettings={handleOpenRelaySettings}
        showTrigger={false}
      />
    </div>
  );
});
