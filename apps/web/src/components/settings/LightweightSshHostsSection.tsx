import type { DesktopSshEnvironmentTarget, EnvironmentId } from "@t3tools/contracts";

interface LightweightSshHost {
  readonly id: string;
  readonly label: string;
  readonly alias: string;
  readonly hostname: string;
  readonly username: string | null;
  readonly port: number | null;
  readonly description: string | null;
  readonly tags: readonly string[];
  readonly os: string | null;
  readonly arch: string | null;
  readonly hasBotvisServer: boolean | null;
  readonly lastCheckedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}
import {
  ArrowUpCircleIcon,
  RefreshCwIcon,
  ServerIcon,
  TerminalIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { T, useGT, Var } from "gt-react";
import { pipe } from "effect/Function";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";

import { connectSshEnvironment as connectSshEnvironmentAtom } from "~/connection/onboarding";
import { useResolvedActiveHostEnvironmentId } from "~/state/activeHost";
import { createEnvironmentFetch } from "~/state/environmentFetch";
import { useEnvironmentHttpBaseUrl, usePrimaryEnvironmentId } from "~/state/environments";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { formatDesktopSshConnectionError } from "./ConnectionsSettings.logic";
import { resolveRelayApiUrl } from "./RemoteRelayCard.logic";
import { SettingsSection } from "./settingsLayout";

function formatSshHostAddress(host: LightweightSshHost): string {
  const dest = host.hostname || host.alias;
  const withUser = host.username ? `${host.username}@${dest}` : dest;
  return host.port && host.port !== 22 ? `${withUser}:${host.port}` : withUser;
}

function toDesktopSshTarget(host: LightweightSshHost): DesktopSshEnvironmentTarget {
  return {
    alias: host.alias,
    hostname: host.hostname,
    username: host.username,
    port: host.port,
  };
}

export function LightweightSshHostsSection({
  refreshSignal,
  environmentId,
}: {
  readonly refreshSignal: number;
  readonly environmentId?: EnvironmentId | null | undefined;
}) {
  const gt = useGT();
  const desktopBridge = window.desktopBridge;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const activeHostEnvironmentId = useResolvedActiveHostEnvironmentId();
  const targetEnvironmentId =
    environmentId !== undefined ? environmentId : (activeHostEnvironmentId ?? primaryEnvironmentId);
  const httpBaseUrl = useEnvironmentHttpBaseUrl(targetEnvironmentId);
  const connectSshEnvironment = useAtomCommand(connectSshEnvironmentAtom, {
    reportFailure: false,
  });

  const [hosts, setHosts] = useState<ReadonlyArray<LightweightSshHost>>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [upgradingHostId, setUpgradingHostId] = useState<string | null>(null);
  const [removingHostId, setRemovingHostId] = useState<string | null>(null);

  const fetchHosts = async () => {
    const envFetch = createEnvironmentFetch(targetEnvironmentId);
    const response = await envFetch(
      resolveRelayApiUrl(httpBaseUrl, "/api/extensions/botvis.core/ssh-hosts"),
      {
        method: "GET",
        credentials: "include",
        headers: { Accept: "application/json" },
      },
    );
    if (!response.ok) return null;
    const payload = (await response.json()) as { hosts?: LightweightSshHost[] };
    return Array.isArray(payload.hosts) ? payload.hosts : null;
  };

  const loadHosts = async () => {
    setIsLoading(true);
    try {
      const nextHosts = await fetchHosts();
      if (nextHosts) setHosts(nextHosts);
    } catch {
      // Ignore transient fetch errors when primary server is not ready yet.
    } finally {
      setIsLoading(false);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads SSH hosts from the server when the environment or refresh signal changes
  useEffect(() => {
    let cancelled = false;
    const envFetch = createEnvironmentFetch(targetEnvironmentId);
    void envFetch(resolveRelayApiUrl(httpBaseUrl, "/api/extensions/botvis.core/ssh-hosts"), {
      method: "GET",
      credentials: "include",
      headers: { Accept: "application/json" },
    })
      .then(async (response) => {
        if (!response.ok) return null;
        const payload = (await response.json()) as { hosts?: LightweightSshHost[] };
        return Array.isArray(payload.hosts) ? payload.hosts : null;
      })
      .then((nextHosts) => {
        if (!cancelled) {
          setHosts(nextHosts ?? []);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHosts([]);
        }
      });
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- refreshSignal intentionally retriggers the host list fetch
  }, [httpBaseUrl, refreshSignal, targetEnvironmentId]);

  const handleOpenTerminal = async (host: LightweightSshHost) => {
    if (!desktopBridge?.openSshTerminal) {
      toastManager.add({
        type: "error",
        title: gt("Terminal unavailable"),
        description: gt("Opening a native SSH terminal requires the Botvis desktop app."),
      });
      return;
    }
    try {
      await desktopBridge.openSshTerminal(toDesktopSshTarget(host));
    } catch (err) {
      toastManager.add({
        type: "error",
        title: gt("Couldn't open SSH terminal"),
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleUpgradeToFullEnvironment = async (host: LightweightSshHost) => {
    setUpgradingHostId(host.id);
    const result = await connectSshEnvironment({
      target: toDesktopSshTarget(host),
      label: host.label,
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt("Couldn't upgrade SSH host"),
          description: pipe(squashAtomCommandFailure(result), formatDesktopSshConnectionError),
        });
      }
      setUpgradingHostId(null);
      return;
    }
    toastManager.add({
      type: "success",
      title: gt("Upgraded to full environment"),
      description: gt("{host} is now connected as a full Botvis environment.", {
        host: host.label,
      }),
    });
    setUpgradingHostId(null);
  };

  const handleRemove = async (host: LightweightSshHost) => {
    setRemovingHostId(host.id);
    try {
      const envFetch = createEnvironmentFetch(targetEnvironmentId);
      const response = await envFetch(
        resolveRelayApiUrl(
          httpBaseUrl,
          `/api/extensions/botvis.core/ssh-hosts/${encodeURIComponent(host.id)}`,
        ),
        {
          method: "DELETE",
          credentials: "include",
        },
      );
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      setHosts((prev) => prev.filter((item) => item.id !== host.id));
      toastManager.add({
        type: "success",
        title: gt("SSH host removed"),
        description: gt("{host} was removed from lightweight SSH hosts.", { host: host.label }),
      });
    } catch (err) {
      toastManager.add({
        type: "error",
        title: gt("Couldn't remove SSH host"),
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRemovingHostId(null);
    }
  };

  if (hosts.length === 0) return null;

  return (
    <SettingsSection
      title={gt("Lightweight SSH hosts (No install)")}
      headerAction={
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          disabled={isLoading}
          onClick={() => void loadHosts()}
        >
          <RefreshCwIcon className={isLoading ? "size-3 animate-spin" : "size-3"} />
          <span>
            <T>Refresh</T>
          </span>
        </Button>
      }
    >
      <p className="border-b border-border/60 px-4 py-2.5 text-xs text-muted-foreground">
        {gt(
          "Servers connected over plain SSH without installing Botvis software. Supports native SSH terminal and local Agent/Bot remote commands and file access.",
        )}
      </p>
      <div className="divide-y divide-border/60">
        {hosts.map((host) => {
          const isUpgrading = upgradingHostId === host.id;
          const isRemoving = removingHostId === host.id;
          const osArch = [host.os, host.arch].filter(Boolean).join(" / ");
          return (
            <div
              key={host.id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
            >
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-muted/40 text-muted-foreground">
                  <ServerIcon aria-hidden className="size-4" />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-medium text-foreground">
                      {host.label}
                    </span>
                    <span className="rounded-full border border-border/70 bg-muted/40 px-2 py-0.5 text-2xs text-muted-foreground">
                      <T>No install</T>
                    </span>
                    {osArch ? (
                      <span className="text-2xs text-muted-foreground">{osArch}</span>
                    ) : null}
                  </div>
                  <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
                    <Var>{formatSshHostAddress(host)}</Var>
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {desktopBridge?.openSshTerminal ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={isUpgrading || isRemoving}
                    onClick={() => void handleOpenTerminal(host)}
                  >
                    <TerminalIcon className="size-3" />
                    <span>
                      <T>SSH Terminal</T>
                    </span>
                  </Button>
                ) : null}
                {desktopBridge ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={isUpgrading || isRemoving}
                    onClick={() => void handleUpgradeToFullEnvironment(host)}
                  >
                    {isUpgrading ? <Spinner size="xs" /> : <ArrowUpCircleIcon className="size-3" />}
                    <span>{isUpgrading ? gt("Upgrading…") : gt("Upgrade to full")}</span>
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  disabled={isUpgrading || isRemoving}
                  aria-label={gt("Remove {host}", { host: host.label })}
                  onClick={() => void handleRemove(host)}
                >
                  <Trash2Icon className="size-3.5" />
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </SettingsSection>
  );
}
