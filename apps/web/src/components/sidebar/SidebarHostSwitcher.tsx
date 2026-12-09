import { useAtomValue } from "@effect/atom-react";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  CheckIcon,
  ChevronsUpDownIcon,
  GlobeIcon,
  LaptopIcon,
  PlusIcon,
} from "lucide-react";
import { memo, useState } from "react";

import { isDesktopLocalConnectionTarget } from "~/connection/desktopLocal";
import { cn } from "~/lib/utils";
import {
  setActiveHostEnvironmentId,
  useActiveHostEnvironmentId,
} from "~/state/activeHost";
import { useEnvironments } from "~/state/environments";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import {
  ConnectionStatusDot,
  connectionPhaseDotClassName,
  connectionPhasePingClassName,
} from "../ConnectionStatusDot";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { AddEnvironmentDialog } from "../settings/AddEnvironmentDialog";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  buildHostSwitcherState,
  type HostSwitcherSourceEnvironment,
} from "./SidebarHostSwitcher.logic";

/**
 * Compact Mira-style Host Switcher pinned above the sidebar footer.
 * Shows the active host machine (local or remote), lets users switch between
 * connected computers in one click, and provides a direct entry to connect
 * another computer without hunting through Settings.
 */
export const SidebarHostSwitcher = memo(function SidebarHostSwitcher() {
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  const localEnvironmentId = useAtomValue(localEnvironmentIdAtom);
  const preferredHostId = useActiveHostEnvironmentId();

  const [popoverOpen, setPopoverOpen] = useState(false);
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [addDialogError, setAddDialogError] = useState<string | null>(null);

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
        label: environment.label || (isLocal ? "本机" : "远程电脑"),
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

  const handleSelectHost = (environmentId: HostSwitcherSourceEnvironment["environmentId"], label: string) => {
    setActiveHostEnvironmentId(environmentId);
    setPopoverOpen(false);
    if (activeHost && activeHost.environmentId !== environmentId) {
      toastManager.add({
        type: "success",
        title: `已切换主操作宿主机：${label}`,
      });
    }
  };

  const handleOpenAddComputer = () => {
    setPopoverOpen(false);
    setAddDialogError(null);
    setAddDialogOpen(true);
  };

  const handleOpenRelaySettings = () => {
    setPopoverOpen(false);
    void navigate({ to: "/settings/access" });
  };

  return (
    <div data-sidebar-host-switcher="" className="shrink-0">
      <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
        {/* Full-width sidebar trigger */}
        <div data-sidebar-host-switcher-full="">
          <PopoverTrigger
            render={
              <button
                type="button"
                data-testid="sidebar-host-switcher-trigger"
                data-track="sidebar.host_switcher"
                aria-label="切换宿主机"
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
            <ConnectionStatusDot
              dotClassName={activeDotClass}
              pingClassName={activePingClass}
            />
            <span className="min-w-0 flex-1 truncate font-medium text-sidebar-foreground">
              {activeHost
                ? activeHost.isLocal && !switcher.hasMultipleHosts
                  ? `本机 · ${activeHost.label}`
                  : activeHost.label
                : "本机（当前宿主机）"}
            </span>
            {switcher.hasMultipleHosts ? (
              <span className="shrink-0 rounded-full bg-sidebar-row-hover px-1.5 py-0.5 font-mono text-[10px] text-sidebar-muted-foreground tabular-nums">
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
                      aria-label="切换宿主机"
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
              {activeHost ? `宿主机：${activeHost.label}` : "切换宿主机"}
            </TooltipPopup>
          </Tooltip>
        </div>

        <PopoverPopup
          side="top"
          align="start"
          padding="compact"
          width="sm"
          className="w-64"
        >
          <div className="flex items-center justify-between px-1 pb-1.5">
            <span className="text-2xs font-semibold tracking-wide text-muted-foreground">
              {switcher.hasMultipleHosts ? "切换宿主机" : "当前宿主机"}
            </span>
            {switcher.hasMultipleHosts ? (
              <span className="text-2xs text-muted-foreground">
                {switcher.onlineCount} 台在线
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
                    "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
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
                      <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                        {host.isLocal ? "本机" : "远程"}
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
                  {host.active ? (
                    <CheckIcon className="size-3.5 shrink-0 text-primary" />
                  ) : null}
                </button>
              ))
            ) : (
              <div className="flex items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground">
                <LaptopIcon aria-hidden className="size-3.5 shrink-0" />
                <span>本机（当前宿主机）</span>
              </div>
            )}
          </div>

          <div className="mt-2 space-y-0.5 border-t border-border/60 pt-1.5">
            <button
              type="button"
              data-testid="sidebar-host-switcher-add-computer"
              onClick={handleOpenAddComputer}
              className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs font-medium text-foreground transition-colors outline-none hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <PlusIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">连接另一台电脑…</span>
            </button>
            <button
              type="button"
              onClick={handleOpenRelaySettings}
              className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs text-muted-foreground transition-colors outline-none hover:bg-muted/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <GlobeIcon aria-hidden className="size-3.5 shrink-0" />
              <span className="truncate">公网中继与扫码绑定…</span>
            </button>
          </div>
        </PopoverPopup>
      </Popover>

      <AddEnvironmentDialog
        open={addDialogOpen}
        routeTarget={null}
        error={addDialogError}
        savedEnvironments={savedEnvironments}
        onOpenChange={setAddDialogOpen}
        onErrorChange={setAddDialogError}
        showTrigger={false}
      />
    </div>
  );
});
