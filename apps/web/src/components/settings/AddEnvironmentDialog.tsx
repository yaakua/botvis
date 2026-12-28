import { plainErrorSentence, thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { m } from "~/i18n/messages";
import { pipe } from "effect/Function";
import {
  CheckIcon,
  ChevronsLeftRightEllipsisIcon,
  CopyIcon,
  GlobeIcon,
  LaptopIcon,
  Link2Icon,
  PlusIcon,
  RefreshCwIcon,
  Share2Icon,
  TerminalIcon,
} from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  type DesktopDiscoveredSshHost,
  type DesktopSshEnvironmentTarget,
} from "@t3tools/contracts";
import {
  RelayConnectionRegistration,
  RelayConnectionTarget,
} from "@t3tools/client-runtime/connection";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as Option from "effect/Option";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "../../lib/utils";
import { ConnectionStatusDot } from "../ConnectionStatusDot";
import { formatDesktopSshTarget } from "./EnvironmentRow";
import { Input } from "../ui/input";
import { CommandShortcut } from "../ui/command";
import {
  Autocomplete,
  AutocompleteEmpty,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
  AutocompletePopup,
} from "../ui/autocomplete";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { AnimatedHeight } from "../AnimatedHeight";
import { environmentCatalog } from "~/connection/catalog";
import {
  connectPairing as connectPairingAtom,
  connectSshEnvironment as connectSshEnvironmentAtom,
} from "~/connection/onboarding";
import { useEnvironmentQuery } from "~/state/query";
import { desktopSshHostsStateAtom, filterDiscoveredSshHosts } from "~/state/desktopSshHosts";
import {
  type EnvironmentPresentation,
  useEnvironmentHttpBaseUrl,
  usePrimaryEnvironmentId,
  useRelayEnvironmentDiscovery,
} from "~/state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { primaryServerKeybindingsAtom } from "~/state/server";
import {
  resolveShortcutCommand,
  shortcutLabelForCommand,
  threadJumpCommandForIndex,
  threadJumpIndexFromCommand,
} from "../../keybindings";
import {
  parseManualDesktopSshTarget,
  parsePairingUrlFields,
  parseRemotePairingFields,
  formatDesktopSshConnectionError,
} from "./ConnectionsSettings.logic";
import {
  formatPairingCodeDisplay,
  resolveRelayApiUrl,
  resolveRelayConnectionBadge,
} from "./RemoteRelayCard.logic";
import { useRemotePairingSession } from "./useRemotePairingSession";
import {
  DEFAULT_CLIENT_RELAY_NODES,
  applyRelayNodeToHost,
  detectSelectedRelayRegion,
  formatClientRelayLatency,
  pickFastestRelayNode,
  probeClientRelayNodes,
  type ClientRelayNodeProbeResult,
} from "./clientRelayNodes";

const SSH_PROTOCOL_NAME = "SSH";
const EMPTY_DISCOVERED_SSH_HOSTS: ReadonlyArray<DesktopDiscoveredSshHost> = [];
// known_hosts can list one host on several ports. Its own bracketed form keeps an IPv6
// host's port separate from the address; no portless known_hosts entry has that form.
const sshHostSuggestionValue = (target: DesktopDiscoveredSshHost) =>
  target.port === null ? target.alias : `[${target.alias}]:${target.port}`;

export function AddEnvironmentDialog({
  open,
  routeTarget,
  error,
  savedEnvironments,
  onOpenChange,
  onErrorChange,
  onOpenRelaySettings,
  onLightweightSshHostAdded,
  showTrigger = true,
}: {
  readonly open: boolean;
  readonly routeTarget: EnvironmentPresentation | null;
  readonly error: string | null;
  readonly savedEnvironments: ReadonlyArray<EnvironmentPresentation>;
  readonly onOpenChange: (open: boolean) => void;
  readonly onErrorChange: (error: string | null) => void;
  readonly onOpenRelaySettings?: () => void;
  readonly onLightweightSshHostAdded?: () => void;
  readonly showTrigger?: boolean;
}) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const desktopBridge = window.desktopBridge;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const httpBaseUrl = useEnvironmentHttpBaseUrl(primaryEnvironmentId);
  const connectPairing = useAtomCommand(connectPairingAtom, { reportFailure: false });
  const connectSshEnvironment = useAtomCommand(connectSshEnvironmentAtom, {
    reportFailure: false,
  });
  const registerEnvironment = useAtomCommand(environmentCatalog.register, {
    reportFailure: false,
  });
  const relayDiscoveryState = useRelayEnvironmentDiscovery();
  const savedDesktopSshEnvironmentKeys = (() => {
    const keys = new Set<string>();
    for (const environment of savedEnvironments) {
      const profile = environment.entry.profile;
      if (
        environment.entry.target._tag !== "SshConnectionTarget" ||
        Option.isNone(profile) ||
        profile.value._tag !== "SshConnectionProfile"
      ) {
        continue;
      }
      const target = profile.value.target;
      keys.add(target.alias);
      keys.add(formatDesktopSshTarget(target));
    }
    return keys;
  })();
  const [dialogDirection, setDialogDirection] = useState<"connect" | "share">("connect");
  const [savedBackendMode, setSavedBackendMode] = useState<"remote" | "ssh">("remote");
  const [savedBackendHost, setSavedBackendHost] = useState("");
  const [savedBackendPairingCode, setSavedBackendPairingCode] = useState("");
  const [pairingLinkDetected, setPairingLinkDetected] = useState(false);
  const [savedBackendSshHost, setSavedBackendSshHost] = useState("");
  const [savedBackendSshUsername, setSavedBackendSshUsername] = useState("");
  const [savedBackendSshPort, setSavedBackendSshPort] = useState("");
  const [sshInstallMode, setSshInstallMode] = useState<"full" | "lightweight">("full");
  const [sshHostSuggestionsOpen, setSshHostSuggestionsOpen] = useState(false);
  const highlightedSshHostRef = useRef<DesktopDiscoveredSshHost | undefined>(undefined);
  const [isAddingSavedBackend, setIsAddingSavedBackend] = useState(false);
  const [lastCopiedKind, setLastCopiedKind] = useState<"code" | "url" | null>(null);
  const [relayProbes, setRelayProbes] = useState<ReadonlyArray<ClientRelayNodeProbeResult>>(() =>
    DEFAULT_CLIENT_RELAY_NODES.map((node) => ({
      ...node,
      status: "probing" as const,
      latencyMs: null,
    })),
  );
  const [isProbingRelays, setIsProbingRelays] = useState(false);

  const isShareDirectionActive = open && routeTarget === null && dialogDirection === "share";
  const isConnectDirectionActive = open && (routeTarget !== null || dialogDirection === "connect");

  const sharePairingSession = useRemotePairingSession({
    active: isShareDirectionActive,
    httpBaseUrl,
    primaryEnvironmentId,
    unavailableErrorMessage: gt(
      "Could not generate a pairing link for this computer. Check that the local server and public relay are running.",
    ),
    fallbackErrorAction: "generate a pairing link",
  });

  const { copyToClipboard, isCopied } = useCopyToClipboard<{ kind: "code" | "url" }>({
    onError: (copyError) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Copy failed"),
          description: copyError.message,
        }),
      );
    },
  });

  const handleCopyShareField = (value: string, kind: "code" | "url") => {
    setLastCopiedKind(kind);
    copyToClipboard(value, { kind });
  };

  const runRelayProbe = async () => {
    setIsProbingRelays(true);
    setRelayProbes((prev) =>
      prev.map((node) => ({ ...node, status: "probing" as const, latencyMs: null })),
    );
    const results = await probeClientRelayNodes(DEFAULT_CLIENT_RELAY_NODES);
    setRelayProbes(results);
    setIsProbingRelays(false);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- probes regional relay endpoints when the remote connection dialog opens
  useEffect(() => {
    if (!isConnectDirectionActive || savedBackendMode !== "remote") return;
    let cancelled = false;
    void probeClientRelayNodes(DEFAULT_CLIENT_RELAY_NODES).then((results) => {
      if (!cancelled) {
        setRelayProbes(results);
        setIsProbingRelays(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isConnectDirectionActive, savedBackendMode]);

  const selectedRelayRegion = detectSelectedRelayRegion(
    savedBackendHost,
    DEFAULT_CLIENT_RELAY_NODES,
  );
  const fastestRelayNode = pickFastestRelayNode(relayProbes);
  const savedBackendSessionRef = useRef(0);
  const isSshDiscoveryActive =
    desktopBridge !== undefined && isConnectDirectionActive && savedBackendMode === "ssh";
  const desktopSshHosts = useEnvironmentQuery(
    isSshDiscoveryActive ? desktopSshHostsStateAtom : null,
    resolveMessage,
  );
  // The discovery atom is kept alive across dialog opens, so re-read SSH config
  // each time the SSH tab is shown; stale hosts stay visible while it refreshes.
  const refreshDesktopSshHosts = desktopSshHosts.refresh;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- rereads desktop SSH config through the bridge each time the SSH tab is shown
  useEffect(() => {
    if (isSshDiscoveryActive) refreshDesktopSshHosts();
  }, [isSshDiscoveryActive, refreshDesktopSshHosts]);
  const discoveredSshHosts = desktopSshHosts.data ?? EMPTY_DISCOVERED_SSH_HOSTS;
  const unsavedDiscoveredSshHosts = discoveredSshHosts.filter((target) => {
    const address = formatDesktopSshTarget(target);
    return (
      !savedDesktopSshEnvironmentKeys.has(target.alias) &&
      (target.source === "ssh-config" || !savedDesktopSshEnvironmentKeys.has(address))
    );
  });
  const filteredDiscoveredSshHosts = filterDiscoveredSshHosts(
    unsavedDiscoveredSshHosts,
    savedBackendSshHost,
  );
  const isLoadingDiscoveredSshHosts = desktopSshHosts.isPending && desktopSshHosts.data === null;
  const discoveredSshHostsError = desktopSshHosts.error;
  const hasSshHostSuggestionContent =
    desktopBridge !== undefined &&
    (isLoadingDiscoveredSshHosts || unsavedDiscoveredSshHosts.length > 0);
  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      savedBackendSessionRef.current += 1;
      setDialogDirection("connect");
      setSavedBackendMode("remote");
      setSavedBackendHost("");
      setSavedBackendPairingCode("");
      setPairingLinkDetected(false);
      setSavedBackendSshHost("");
      setSavedBackendSshUsername("");
      setSavedBackendSshPort("");
      setSshInstallMode("full");
      setLastCopiedKind(null);
    }
    onOpenChange(nextOpen);
  };
  const connectSavedBackendSshTarget = async (target: DesktopSshEnvironmentTarget) => {
    const session = savedBackendSessionRef.current;
    setIsAddingSavedBackend(true);
    onErrorChange(null);
    const result = await connectSshEnvironment({
      target,
      label: "",
      ...(routeTarget ? { expectedEnvironmentId: routeTarget.environmentId } : {}),
    });
    if (result._tag === "Failure") {
      if (session === savedBackendSessionRef.current && !isAtomCommandInterrupted(result)) {
        pipe(squashAtomCommandFailure(result), formatDesktopSshConnectionError, onErrorChange);
      }
      setIsAddingSavedBackend(false);
      return;
    }

    handleOpenChange(false);
    toastManager.add({
      type: "success",
      title: routeTarget ? gt("Route added") : gt("Environment connected"),
      description: routeTarget
        ? gt("{environment} can now be reached over SSH {host}.", {
            environment: routeTarget.label,
            host: target.alias,
          })
        : gt("{host} is ready over an SSH-managed tunnel.", { host: target.alias }),
    });
    setIsAddingSavedBackend(false);
  };

  const connectLightweightSshHost = async (target: DesktopSshEnvironmentTarget) => {
    const session = savedBackendSessionRef.current;
    setIsAddingSavedBackend(true);
    onErrorChange(null);
    try {
      let os: string | null = null;
      let arch: string | null = null;
      let hasBotvisServer: boolean | null = null;
      let lastCheckedAt: string | null = null;

      if (desktopBridge?.testSshHost) {
        const probe = await desktopBridge.testSshHost(target);
        if (session !== savedBackendSessionRef.current) return;
        if (!probe.ok) {
          onErrorChange(
            probe.error?.trim()
              ? formatDesktopSshConnectionError(new Error(probe.error))
              : gt("Could not connect to SSH host."),
          );
          setIsAddingSavedBackend(false);
          return;
        }
        os = probe.os ?? null;
        arch = probe.arch ?? null;
        hasBotvisServer = typeof probe.hasBotvisServer === "boolean" ? probe.hasBotvisServer : null;
        // oxlint-disable-next-line react/purity -- async submit handler timestamp
        lastCheckedAt = new Date().toISOString();
      }

      const response = await fetch(
        resolveRelayApiUrl(httpBaseUrl, "/api/extensions/botvis.core/ssh-hosts"),
        {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            label: target.alias,
            alias: target.alias,
            hostname: target.hostname,
            username: target.username,
            port: target.port,
            os,
            arch,
            hasBotvisServer,
            lastCheckedAt,
          }),
        },
      );
      if (session !== savedBackendSessionRef.current) return;
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error || `HTTP ${response.status}`);
      }

      onLightweightSshHostAdded?.();
      handleOpenChange(false);
      toastManager.add({
        type: "success",
        title: gt("SSH host added"),
        description: gt(
          "{host} saved in lightweight SSH mode (no software installed on the server).",
          { host: target.alias },
        ),
      });
    } catch (err) {
      if (session === savedBackendSessionRef.current) {
        onErrorChange(formatDesktopSshConnectionError(err));
      }
    } finally {
      if (session === savedBackendSessionRef.current) {
        setIsAddingSavedBackend(false);
      }
    }
  };

  const handleAddSavedBackend = async () => {
    if (savedBackendMode === "ssh") {
      let target: DesktopSshEnvironmentTarget;
      try {
        target = parseManualDesktopSshTarget({
          host: savedBackendSshHost,
          username: savedBackendSshUsername,
          port: savedBackendSshPort,
        });
      } catch (error) {
        onErrorChange(formatDesktopSshConnectionError(error));
        return;
      }

      if (routeTarget === null && sshInstallMode === "lightweight") {
        await connectLightweightSshHost(target);
        return;
      }
      await connectSavedBackendSshTarget(target);
      return;
    }

    setIsAddingSavedBackend(true);
    onErrorChange(null);
    let remotePairingInput: ReturnType<typeof parseRemotePairingFields>;
    try {
      remotePairingInput = parseRemotePairingFields({
        host: savedBackendHost,
        pairingCode: savedBackendPairingCode,
      });
    } catch (error) {
      const message = plainErrorSentence(error, "add this computer");
      onErrorChange(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Couldn't add the computer"),
          description: message,
        }),
      );
      setIsAddingSavedBackend(false);
      return;
    }

    const result = await connectPairing({
      ...remotePairingInput,
      ...(routeTarget ? { expectedEnvironmentId: routeTarget.environmentId } : {}),
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        const message = plainErrorSentence(error, "add this computer");
        onErrorChange(message);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Couldn't add the computer"),
            description: message,
          }),
        );
      }
      setIsAddingSavedBackend(false);
      return;
    }

    handleOpenChange(false);
    toastManager.add(
      routeTarget
        ? {
            type: "success",
            title: gt("Route added"),
            description: gt("{environment} now has another way to connect.", {
              environment: routeTarget.label,
            }),
          }
        : {
            type: "success",
            title: gt("Backend added"),
            description: gt("The environment is saved and will reconnect on app startup."),
          },
    );
    setIsAddingSavedBackend(false);
  };

  const handleSavedBackendSshFieldKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && savedBackendSshHost.trim().length > 0) {
      event.preventDefault();
      void handleAddSavedBackend();
    }
  };

  const handleSelectSshHostSuggestion = async (target: DesktopDiscoveredSshHost) => {
    if (isAddingSavedBackend || !desktopBridge) return;

    const session = savedBackendSessionRef.current;
    setIsAddingSavedBackend(true);
    onErrorChange(null);
    setSavedBackendSshHost(target.alias);
    let resolved: DesktopSshEnvironmentTarget;
    try {
      resolved = await desktopBridge.resolveSshHost(target.alias);
    } catch (error) {
      if (session === savedBackendSessionRef.current) {
        onErrorChange(formatDesktopSshConnectionError(error));
      }
      setIsAddingSavedBackend(false);
      return;
    }
    if (session !== savedBackendSessionRef.current) {
      setIsAddingSavedBackend(false);
      return;
    }
    if (target.port !== null) resolved = { ...resolved, port: target.port };
    setSavedBackendSshUsername(resolved.username ?? "");
    setSavedBackendSshPort(resolved.port === null ? "" : String(resolved.port));
    if (routeTarget === null && sshInstallMode === "lightweight") {
      await connectLightweightSshHost(resolved);
      return;
    }
    await connectSavedBackendSshTarget(resolved);
  };

  const handleSavedBackendSshHostKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;

    const isSshHostPopupVisible = sshHostSuggestionsOpen && hasSshHostSuggestionContent;
    if (isSshHostPopupVisible) {
      const command = resolveShortcutCommand(event, keybindings, {
        platform: navigator.platform,
        context: { modelPickerOpen: false },
      });
      const index = threadJumpIndexFromCommand(command ?? "");
      const target = index === null ? undefined : filteredDiscoveredSshHosts[index];
      if (target) {
        event.preventDefault();
        event.stopPropagation();
        setSshHostSuggestionsOpen(false);
        void handleSelectSshHostSuggestion(target);
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }

    const hasHighlightedSshHost =
      isSshHostPopupVisible && highlightedSshHostRef.current !== undefined;
    if (
      !event.defaultPrevented &&
      !hasHighlightedSshHost &&
      event.key === "Enter" &&
      savedBackendSshHost.trim().length > 0
    ) {
      event.preventDefault();
      void handleAddSavedBackend();
    }
  };

  const handleSavedBackendHostChange = (value: string) => {
    const parsedPairingUrl = parsePairingUrlFields(value);
    if (parsedPairingUrl) {
      setSavedBackendHost(parsedPairingUrl.host);
      setSavedBackendPairingCode(parsedPairingUrl.pairingCode);
      setPairingLinkDetected(true);
      return;
    }
    setPairingLinkDetected(false);
    setSavedBackendHost(value);
  };

  const handleSavedBackendPairingCodeChange = (value: string) => {
    const parsedPairingUrl = parsePairingUrlFields(value);
    if (parsedPairingUrl) {
      setSavedBackendHost(parsedPairingUrl.host);
      setSavedBackendPairingCode(parsedPairingUrl.pairingCode);
      setPairingLinkDetected(true);
      return;
    }
    setPairingLinkDetected(false);
    setSavedBackendPairingCode(value);
  };

  const handleSavedBackendRemoteKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (
      event.key === "Enter" &&
      !isAddingSavedBackend &&
      savedBackendHost.trim().length > 0 &&
      (savedBackendPairingCode.trim().length > 0 ||
        parsePairingUrlFields(savedBackendHost) !== null)
    ) {
      event.preventDefault();
      void handleAddSavedBackend();
    }
  };
  const renderConnectionModeCard = (input: {
    readonly mode: "remote" | "ssh";
    readonly title: string;
    readonly description: string;
    readonly icon?: ReactNode;
  }) => {
    const selected = savedBackendMode === input.mode;
    return (
      <button
        type="button"
        aria-pressed={selected}
        className={cn(
          "group flex min-h-24 items-start gap-3 rounded-lg border p-4 text-left",
          selected ? "border-primary/50 bg-primary/5" : "border-border/60 hover:bg-muted/40",
        )}
        disabled={isAddingSavedBackend}
        onClick={() => {
          if (!selected) onErrorChange(null);
          setSavedBackendMode(input.mode);
        }}
      >
        {input.icon ? (
          <span
            className={cn(
              "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md border",
              selected
                ? "border-primary/30 bg-primary/10 text-primary"
                : "border-border/70 bg-background text-muted-foreground group-hover:text-foreground",
            )}
          >
            {input.icon}
          </span>
        ) : null}
        <span className="min-w-0">
          <span className="block text-sm font-medium text-foreground">{input.title}</span>
          <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
            {input.description}
          </span>
        </span>
      </button>
    );
  };

  const renderRemoteFields = () => (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-foreground">
            <T>Pairing link or host</T>
          </span>
          <Input
            value={savedBackendHost}
            onChange={(event) => handleSavedBackendHostChange(event.target.value)}
            onKeyDown={handleSavedBackendRemoteKeyDown}
            placeholder="backend.example.com"
            disabled={isAddingSavedBackend}
            spellCheck={false}
          />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-foreground">
            <T>Pairing code</T>
          </span>
          <Input
            value={savedBackendPairingCode}
            onChange={(event) => handleSavedBackendPairingCodeChange(event.target.value)}
            onKeyDown={handleSavedBackendRemoteKeyDown}
            placeholder={gt("PAIRCODE")}
            disabled={isAddingSavedBackend}
            spellCheck={false}
          />
        </label>
      </div>
      <div>
        {pairingLinkDetected ? (
          <span className="mt-1 flex items-center gap-1.5 text-2xs text-success">
            <CheckIcon aria-hidden className="size-3 shrink-0" />
            <T>Pairing link detected. Press Enter or click below to connect.</T>
          </span>
        ) : (
          <span className="mt-1 block text-2xs text-muted-foreground">
            <T>Paste a full pairing URL here to fill both fields automatically.</T>
          </span>
        )}
      </div>
      <div className="rounded-lg border border-border/80 bg-muted/20 p-2.5">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-foreground">
            {gt("Relay regions & latency")}
          </span>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={isProbingRelays || isAddingSavedBackend}
            onClick={() => void runRelayProbe()}
          >
            {isProbingRelays ? gt("Testing…") : gt("Retest")}
          </Button>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {relayProbes.map((node) => {
            const isSelected = selectedRelayRegion === node.region;
            const isFastest = fastestRelayNode?.region === node.region;
            return (
              <button
                key={node.id}
                type="button"
                disabled={isAddingSavedBackend}
                onClick={() => setSavedBackendHost((prev) => applyRelayNodeToHost(prev, node.url))}
                className={cn(
                  "flex flex-col items-start rounded-md border px-2.5 py-2 text-left transition-colors",
                  isSelected
                    ? "border-primary bg-primary/10 text-foreground"
                    : "border-border bg-background/80 text-foreground hover:bg-muted/60",
                )}
              >
                <div className="flex w-full items-center justify-between gap-1">
                  <span className="text-xs font-medium">{resolveMessage(node.label)}</span>
                  {isFastest ? (
                    <span className="rounded bg-primary/15 px-1 py-0.5 text-3xs font-medium text-primary">
                      {gt("Fastest")}
                    </span>
                  ) : null}
                </div>
                <span
                  className={cn(
                    "mt-1 text-xs tabular-nums",
                    node.status === "online"
                      ? "text-success"
                      : node.status === "probing"
                        ? "text-muted-foreground"
                        : "text-destructive",
                  )}
                >
                  {formatClientRelayLatency(node, resolveMessage)}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
  const relayRouteOffer =
    routeTarget !== null &&
    !routeTarget.relayManaged &&
    relayDiscoveryState.environments.has(routeTarget.environmentId)
      ? relayDiscoveryState.environments.get(routeTarget.environmentId)!.environment
      : null;
  const addRelayRoute = async () => {
    if (relayRouteOffer === null || routeTarget === null) return;
    setIsAddingSavedBackend(true);
    const result = await registerEnvironment(
      new RelayConnectionRegistration({
        target: new RelayConnectionTarget({
          environmentId: relayRouteOffer.environmentId,
          label: routeTarget.label,
        }),
      }),
    );
    setIsAddingSavedBackend(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        onErrorChange(
          error instanceof Error
            ? (thrownErrorMessage(error, m) ?? error.message)
            : gt("Could not add the route."),
        );
      }
      return;
    }
    handleOpenChange(false);
    toastManager.add({
      type: "success",
      title: gt("Route added"),
      description: gt(
        "{environment} falls back to Botvis Connect when its other routes are unreachable.",
        { environment: routeTarget.label },
      ),
    });
  };
  const renderRemoteModeBody = () => (
    <div className="space-y-4">
      {relayRouteOffer !== null ? (
        <div className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2">
          <p className="text-xs text-muted-foreground">
            <T>This machine is on your Botvis Connect account. Use it as a fallback route.</T>
          </p>
          <Button
            size="xs"
            variant="outline"
            disabled={isAddingSavedBackend}
            onClick={() => void addRelayRoute()}
          >
            <T>Add Botvis Connect</T>
          </Button>
        </div>
      ) : null}
      {renderRemoteFields()}
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      <Button
        variant="outline"
        className="w-full"
        disabled={isAddingSavedBackend}
        onClick={() => void handleAddSavedBackend()}
      >
        <PlusIcon className="size-3.5" />
        {isAddingSavedBackend
          ? gt("Adding…")
          : routeTarget
            ? gt("Add route")
            : gt("Add environment")}
      </Button>
    </div>
  );
  const renderSshFields = () => (
    <div className="space-y-4">
      <div className="space-y-3">
        <div className="block">
          <label
            htmlFor="saved-backend-ssh-host"
            className="mb-1.5 block text-xs font-medium text-foreground"
          >
            <T>SSH host or alias</T>
          </label>
          <Autocomplete
            items={filteredDiscoveredSshHosts}
            itemToStringValue={sshHostSuggestionValue}
            mode="none"
            openOnInputClick
            open={sshHostSuggestionsOpen}
            onOpenChange={setSshHostSuggestionsOpen}
            onItemHighlighted={(target) => {
              highlightedSshHostRef.current = target;
            }}
            value={savedBackendSshHost}
            onValueChange={(value, eventDetails) => {
              setSavedBackendSshHost(value);
              if (eventDetails.reason !== "item-press") return;

              const target = filteredDiscoveredSshHosts.find(
                (host) => sshHostSuggestionValue(host) === value,
              );
              if (target) void handleSelectSshHostSuggestion(target);
            }}
          >
            <AutocompleteInput
              id="saved-backend-ssh-host"
              onKeyDown={handleSavedBackendSshHostKeyDown}
              placeholder={gt("Search hosts or type devbox")}
              disabled={isAddingSavedBackend}
              spellCheck={false}
            />
            {hasSshHostSuggestionContent ? (
              <AutocompletePopup>
                {isLoadingDiscoveredSshHosts ? (
                  <div className="px-3 py-2 text-xs text-muted-foreground">
                    <T>Loading hosts…</T>
                  </div>
                ) : filteredDiscoveredSshHosts.length > 0 ? (
                  <AutocompleteList className="max-h-72">
                    {filteredDiscoveredSshHosts.map((target, index) => {
                      const address = formatDesktopSshTarget(target);
                      const shortcutCommand = index < 9 ? threadJumpCommandForIndex(index) : null;
                      const shortcutLabel = shortcutCommand
                        ? shortcutLabelForCommand(keybindings, shortcutCommand, navigator.platform)
                        : null;
                      return (
                        <AutocompleteItem
                          key={`${target.alias}:${target.hostname}:${target.port ?? ""}`}
                          value={target}
                          className="h-8 min-h-8 whitespace-nowrap"
                        >
                          <span className="min-w-0 truncate text-sm font-medium">
                            {target.alias}
                          </span>
                          {address !== target.alias ? (
                            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                              {address}
                            </span>
                          ) : (
                            <span className="flex-1" />
                          )}
                          {shortcutLabel ? (
                            <CommandShortcut className="shrink-0">{shortcutLabel}</CommandShortcut>
                          ) : null}
                        </AutocompleteItem>
                      );
                    })}
                  </AutocompleteList>
                ) : (
                  <AutocompleteEmpty className="break-all">
                    <T>
                      No hosts match "<Var>{savedBackendSshHost.trim()}</Var>".
                    </T>
                  </AutocompleteEmpty>
                )}
              </AutocompletePopup>
            ) : null}
          </Autocomplete>
        </div>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_7rem]">
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-foreground">
              <T>Username</T>
            </span>
            <Input
              value={savedBackendSshUsername}
              onChange={(event) => setSavedBackendSshUsername(event.target.value)}
              onKeyDown={handleSavedBackendSshFieldKeyDown}
              placeholder="root"
              disabled={isAddingSavedBackend}
              spellCheck={false}
            />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-foreground">
              <T>Port</T>
            </span>
            <Input
              value={savedBackendSshPort}
              onChange={(event) => setSavedBackendSshPort(event.target.value)}
              onKeyDown={handleSavedBackendSshFieldKeyDown}
              placeholder="22"
              inputMode="numeric"
              disabled={isAddingSavedBackend}
              spellCheck={false}
            />
          </label>
        </div>
        {routeTarget === null ? (
          <div className="space-y-2">
            <span className="block text-xs font-medium text-foreground">
              <T>Connection mode</T>
            </span>
            <div className="grid gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                aria-pressed={sshInstallMode === "full"}
                disabled={isAddingSavedBackend}
                onClick={() => {
                  if (sshInstallMode !== "full") onErrorChange(null);
                  setSshInstallMode("full");
                }}
                className={cn(
                  "flex flex-col items-start gap-1.5 rounded-xl border p-3 text-left transition-colors",
                  sshInstallMode === "full"
                    ? "border-primary/40 bg-primary/5"
                    : "border-border/70 bg-background hover:bg-accent/50",
                )}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-foreground">
                    <T>Full environment</T>
                  </span>
                  <span className="rounded-full border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-3xs font-medium text-primary">
                    <T>Auto-installs server</T>
                  </span>
                </div>
                <p className="text-2xs leading-relaxed text-muted-foreground">
                  <T>
                    Installs lightweight botvis-server to ~/.botvis/bin/ (or reuses an existing
                    install) and tunnels over SSH.
                  </T>
                </p>
                <ul className="space-y-0.5 text-2xs text-muted-foreground">
                  <li>
                    <T>• Run remote Coding Agents (Claude, Codex, etc.)</T>
                  </li>
                  <li>
                    <T>• Remote workspaces, Git diff &amp; checkpoints</T>
                  </li>
                  <li>
                    <T>• Background tasks &amp; multi-device sync</T>
                  </li>
                </ul>
              </button>

              <button
                type="button"
                aria-pressed={sshInstallMode === "lightweight"}
                disabled={isAddingSavedBackend}
                onClick={() => {
                  if (sshInstallMode !== "lightweight") onErrorChange(null);
                  setSshInstallMode("lightweight");
                }}
                className={cn(
                  "flex flex-col items-start gap-1.5 rounded-xl border p-3 text-left transition-colors",
                  sshInstallMode === "lightweight"
                    ? "border-primary/40 bg-primary/5"
                    : "border-border/70 bg-background hover:bg-accent/50",
                )}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-foreground">
                    <T>Lightweight SSH</T>
                  </span>
                  <span className="rounded-full border border-border/80 bg-muted/60 px-1.5 py-0.5 text-3xs font-medium text-muted-foreground">
                    <T>No install</T>
                  </span>
                </div>
                <p className="text-2xs leading-relaxed text-muted-foreground">
                  <T>
                    Installs nothing on the remote server. Connects purely over standard SSH for ops
                    and terminal work.
                  </T>
                </p>
                <ul className="space-y-0.5 text-2xs text-muted-foreground">
                  <li>
                    <T>• One-click native SSH terminal</T>
                  </li>
                  <li>
                    <T>• Local Agents/Bots run remote commands &amp; edit files</T>
                  </li>
                  <li>
                    <T>• Upgrade to full environment anytime</T>
                  </li>
                </ul>
              </button>
            </div>
          </div>
        ) : null}
        {error || discoveredSshHostsError ? (
          <Alert variant="error">
            <AlertDescription>{error ?? discoveredSshHostsError}</AlertDescription>
          </Alert>
        ) : null}
        <Button
          variant="outline"
          className="w-full"
          disabled={isAddingSavedBackend}
          onClick={() => void handleAddSavedBackend()}
        >
          <PlusIcon className="size-3.5" />
          {isAddingSavedBackend
            ? sshInstallMode === "lightweight" && routeTarget === null
              ? gt("Testing & saving…")
              : gt("Adding…")
            : routeTarget
              ? gt("Add route")
              : sshInstallMode === "lightweight"
                ? gt("Add SSH host (No install)")
                : gt("Add environment")}
        </Button>
      </div>
    </div>
  );

  const shareRelayBadge = sharePairingSession.relayStatus
    ? resolveRelayConnectionBadge(sharePairingSession.relayStatus, resolveMessage)
    : null;

  const renderShareThisComputerBody = () => {
    const { pairing, isLoading, errorMessage, refresh } = sharePairingSession;
    return (
      <div className="space-y-4">
        <div className="space-y-3 rounded-xl border border-border/70 bg-muted/20 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
              {shareRelayBadge ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-background px-2 py-0.5">
                  <ConnectionStatusDot
                    dotClassName={
                      shareRelayBadge.tone === "connected"
                        ? "bg-success"
                        : shareRelayBadge.tone === "connecting"
                          ? "bg-warning"
                          : shareRelayBadge.tone === "error"
                            ? "bg-destructive"
                            : "bg-muted-foreground/40"
                    }
                  />
                  <span>
                    <T>
                      Public relay: <Var>{shareRelayBadge.label}</Var>
                    </T>
                  </span>
                </span>
              ) : null}
              {pairing?.expiresAt ? (
                <span>
                  <T>
                    Expires at <Var>{new Date(pairing.expiresAt).toLocaleTimeString()}</Var>
                  </T>
                </span>
              ) : null}
            </div>
            <Button type="button" size="xs" variant="ghost" disabled={isLoading} onClick={refresh}>
              <RefreshCwIcon className={cn("size-3", isLoading && "animate-spin")} />
              <span>
                <T>Refresh link</T>
              </span>
            </Button>
          </div>

          {isLoading && !pairing ? (
            <div className="flex min-h-32 flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
              <Spinner size="md" />
              <span>
                <T>Generating pairing link…</T>
              </span>
            </div>
          ) : errorMessage && !pairing ? (
            <div className="flex min-h-32 flex-col items-center justify-center gap-3 px-2 text-center">
              <Link2Icon aria-hidden className="size-7 text-muted-foreground/50" />
              <p className="text-xs text-destructive">{errorMessage}</p>
              <Button type="button" size="xs" variant="outline" onClick={refresh}>
                <RefreshCwIcon className="size-3" />
                <span>
                  <T>Retry</T>
                </span>
              </Button>
            </div>
          ) : pairing ? (
            <div className="space-y-2">
              {pairing.pairingUrl ? (
                <div className="flex w-full items-center justify-between gap-2 rounded-lg border border-border/70 bg-background px-3 py-2.5">
                  <div className="min-w-0">
                    <span className="block text-3xs text-muted-foreground">
                      <T>Pairing link</T>
                    </span>
                    <code className="mt-0.5 block truncate font-mono text-xs text-foreground">
                      {pairing.pairingUrl}
                    </code>
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    className="shrink-0"
                    onClick={() => handleCopyShareField(pairing.pairingUrl, "url")}
                  >
                    {isCopied && lastCopiedKind === "url" ? (
                      <CheckIcon className="size-3 text-success" />
                    ) : (
                      <CopyIcon className="size-3" />
                    )}
                    <span>
                      {isCopied && lastCopiedKind === "url" ? gt("Copied") : gt("Copy link")}
                    </span>
                  </Button>
                </div>
              ) : null}

              {pairing.code ? (
                <div className="flex w-full items-center justify-between gap-2 rounded-lg border border-border/70 bg-background px-3 py-2.5">
                  <div className="min-w-0">
                    <span className="block text-3xs text-muted-foreground">
                      <T>Pairing code</T>
                    </span>
                    <code className="mt-0.5 block truncate font-mono text-xs font-semibold tracking-wider text-foreground">
                      {formatPairingCodeDisplay(pairing.code)}
                    </code>
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    className="shrink-0"
                    onClick={() => handleCopyShareField(pairing.code, "code")}
                  >
                    {isCopied && lastCopiedKind === "code" ? (
                      <CheckIcon className="size-3 text-success" />
                    ) : (
                      <CopyIcon className="size-3" />
                    )}
                    <span>
                      {isCopied && lastCopiedKind === "code" ? gt("Copied") : gt("Copy code")}
                    </span>
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        <p className="text-xs leading-relaxed text-muted-foreground">
          <T>
            Copy the pairing link above and paste it into Add Environment on another computer to
            connect directly.
          </T>
        </p>

        {onOpenRelaySettings ? (
          <div className="flex items-center justify-start">
            <Button
              type="button"
              size="sm"
              variant="ghost-muted"
              onClick={() => {
                handleOpenChange(false);
                onOpenRelaySettings();
              }}
            >
              <GlobeIcon className="size-3.5" />
              <span>
                <T>Public relay settings</T>
              </span>
            </Button>
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      {showTrigger ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <DialogTrigger
                render={
                  <Button size="xs" variant="ghost-muted" aria-label={gt("Add environment")}>
                    <PlusIcon className="size-3" />
                    <span>
                      <T>Add environment</T>
                    </span>
                  </Button>
                }
              />
            }
          />
          <TooltipPopup side="top">
            <T>Add environment</T>
          </TooltipPopup>
        </Tooltip>
      ) : null}
      <DialogPopup className="max-h-[80dvh] sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {routeTarget
              ? gt("Add a route to {environment}", { environment: routeTarget.label })
              : gt("Add Environment")}
          </DialogTitle>
          <DialogDescription>
            {routeTarget
              ? gt(
                  "Pair this machine again over another address, such as its Tailscale name. It joins the existing routes instead of adding a second machine.",
                )
              : gt("Connect to another computer, or share this computer's pairing link.")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-4">
            {routeTarget === null ? (
              <div
                role="tablist"
                aria-label={gt("Connection direction")}
                className="grid grid-cols-2 gap-1 rounded-lg border border-border/60 bg-muted/40 p-1"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={dialogDirection === "connect"}
                  disabled={isAddingSavedBackend}
                  onClick={() => {
                    if (dialogDirection !== "connect") onErrorChange(null);
                    setDialogDirection("connect");
                  }}
                  className={cn(
                    "flex items-center justify-center gap-2 rounded-md px-3 py-2 text-xs font-medium transition-colors",
                    dialogDirection === "connect"
                      ? "bg-background text-foreground shadow-xs ring-1 ring-border/60"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <LaptopIcon aria-hidden className="size-3.5 shrink-0" />
                  <span>
                    <T>Connect to another computer</T>
                  </span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={dialogDirection === "share"}
                  disabled={isAddingSavedBackend}
                  onClick={() => {
                    if (dialogDirection !== "share") onErrorChange(null);
                    setDialogDirection("share");
                  }}
                  className={cn(
                    "flex items-center justify-center gap-2 rounded-md px-3 py-2 text-xs font-medium transition-colors",
                    dialogDirection === "share"
                      ? "bg-background text-foreground shadow-xs ring-1 ring-border/60"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Share2Icon aria-hidden className="size-3.5 shrink-0" />
                  <span>
                    <T>Share this computer</T>
                  </span>
                </button>
              </div>
            ) : null}

            <AnimatedHeight>
              {routeTarget === null && dialogDirection === "share" ? (
                renderShareThisComputerBody()
              ) : (
                <div className="space-y-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    {renderConnectionModeCard({
                      mode: "remote",
                      title: gt("Remote link"),
                      description: gt("Paste a pairing link, or enter a host and pairing code."),
                      icon: <ChevronsLeftRightEllipsisIcon aria-hidden className="size-4" />,
                    })}
                    {desktopBridge
                      ? renderConnectionModeCard({
                          mode: "ssh",
                          title: SSH_PROTOCOL_NAME,
                          description: gt(
                            "Use local SSH config, agent, and tunnels for the backend.",
                          ),
                          icon: <TerminalIcon aria-hidden className="size-4" />,
                        })
                      : null}
                  </div>
                  {savedBackendMode === "ssh" ? renderSshFields() : renderRemoteModeBody()}
                </div>
              )}
            </AnimatedHeight>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
