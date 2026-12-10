import {
  AuthAccessWriteScope,
  AuthStandardClientScopes,
  type EnvironmentId,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { plainErrorSentence } from "@t3tools/client-runtime/errors";
import { T, useGT, Var } from "gt-react";
import {
  CheckIcon,
  CopyIcon,
  GlobeIcon,
  LaptopIcon,
  LinkIcon,
  QrCodeIcon,
  RefreshCwIcon,
  SmartphoneIcon,
  TabletIcon,
  Trash2Icon,
} from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import { authEnvironment } from "~/state/auth";
import { readEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { ConnectionStatusDot } from "../ConnectionStatusDot";
import {
  formatPairingCodeDisplay,
  parseRemotePairingResult,
  parseRemoteRelayStatus,
  resolveRelayApiUrl,
  resolveRelayConnectionBadge,
  type RemotePairingResult,
  type RemoteRelayStatus,
} from "../settings/RemoteRelayCard.logic";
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
import { QRCodeSvg } from "../ui/qr-code";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  buildFallbackPhonePairingResult,
  type ConnectedDeviceItem,
} from "./SidebarHostSwitcher.logic";

export function ConnectedDeviceIcon({
  deviceType,
  className,
}: {
  readonly deviceType: ConnectedDeviceItem["deviceType"];
  readonly className?: string;
}) {
  switch (deviceType) {
    case "mobile":
      return <SmartphoneIcon aria-hidden className={className} />;
    case "tablet":
      return <TabletIcon aria-hidden className={className} />;
    default:
      return <LaptopIcon aria-hidden className={className} />;
  }
}

interface ConnectPhoneDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly httpBaseUrl: string | null;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly connectedDevices: ReadonlyArray<ConnectedDeviceItem>;
  readonly revokingDeviceId: string | null;
  readonly canRevokeUpstream: boolean;
  readonly onRevokeDevice: (device: ConnectedDeviceItem) => void;
  readonly onOpenRelaySettings: () => void;
}

export const ConnectPhoneDialog = memo(function ConnectPhoneDialog(props: ConnectPhoneDialogProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {props.open ? <ConnectPhoneDialogContent {...props} /> : null}
    </Dialog>
  );
});

function ConnectPhoneDialogContent({
  onOpenChange,
  httpBaseUrl,
  primaryEnvironmentId,
  connectedDevices,
  revokingDeviceId,
  canRevokeUpstream,
  onRevokeDevice,
  onOpenRelaySettings,
}: ConnectPhoneDialogProps) {
  const gt = useGT();
  const createPairingCredential = useAtomCommand(authEnvironment.createPairingCredential, {
    reportFailure: false,
  });

  const [pairing, setPairing] = useState<RemotePairingResult | null>(null);
  const [relayStatus, setRelayStatus] = useState<RemoteRelayStatus | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [lastCopiedKind, setLastCopiedKind] = useState<"code" | "url" | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const requestSeqRef = useRef(0);

  const { copyToClipboard, isCopied } = useCopyToClipboard<{ kind: "code" | "url" }>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("复制失败"),
          description: error.message,
        }),
      );
    },
  });

  const handleCopy = (value: string, kind: "code" | "url") => {
    setLastCopiedKind(kind);
    copyToClipboard(value, { kind });
  };

  const handleRefresh = () => {
    setIsLoading(true);
    setErrorMessage(null);
    setRefreshTick((tick) => tick + 1);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches pairing QR and relay status on mount/refresh and aborts on unmount
  useEffect(() => {
    if (refreshTick < 0) return;
    const seq = ++requestSeqRef.current;
    const abortController = new AbortController();

    void (async () => {
      // Fetch relay status in parallel for display badge (best-effort).
      void fetch(resolveRelayApiUrl(httpBaseUrl, "/api/botvis/v1/remote/status"), {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: abortController.signal,
      })
        .then(async (res) => {
          if (!res.ok) return null;
          const data: unknown = await res.json();
          return parseRemoteRelayStatus(data);
        })
        .then((parsed) => {
          if (requestSeqRef.current === seq) {
            setRelayStatus(parsed);
          }
        })
        .catch(() => {
          if (requestSeqRef.current === seq) {
            setRelayStatus(null);
          }
        });

      // 1. Primary path: Go Wails desktop gateway public-relay pairing endpoint.
      let gatewayUnavailable = false;
      try {
        const response = await fetch(
          resolveRelayApiUrl(httpBaseUrl, "/api/botvis/v1/remote/pairing/create"),
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify({}),
            signal: abortController.signal,
          },
        );
        if (response.ok) {
          const data: unknown = await response.json();
          const parsed = parseRemotePairingResult(data);
          if (parsed) {
            if (requestSeqRef.current === seq) {
              setPairing(parsed);
              setErrorMessage(null);
              setIsLoading(false);
            }
            return;
          }
        } else if (response.status === 404 || response.status === 501 || response.status === 503) {
          gatewayUnavailable = true;
        } else {
          gatewayUnavailable = true;
        }
      } catch (error) {
        if (abortController.signal.aborted) return;
        gatewayUnavailable = error instanceof Error || true;
      }

      // 2. Fallback path: Node server direct pairing credential (e.g. pure web/dev mode).
      if (
        gatewayUnavailable &&
        primaryEnvironmentId !== null &&
        readEnvironmentScope(primaryEnvironmentId, AuthAccessWriteScope)
      ) {
        const result = await createPairingCredential({
          environmentId: primaryEnvironmentId,
          input: { scopes: AuthStandardClientScopes },
        });
        if (requestSeqRef.current !== seq) return;
        if (result._tag === "Success") {
          const fallbackBase =
            httpBaseUrl?.trim() || (typeof window !== "undefined" ? window.location.origin : null);
          setPairing(
            buildFallbackPhonePairingResult({
              credential: result.value.credential,
              expiresAt: result.value.expiresAt ? String(result.value.expiresAt) : null,
              baseUrl: fallbackBase,
            }),
          );
          setErrorMessage(null);
          setIsLoading(false);
          return;
        }
        if (!isAtomCommandInterrupted(result)) {
          const err = squashAtomCommandFailure(result);
          setErrorMessage(plainErrorSentence(err, "生成配对二维码"));
          setIsLoading(false);
          return;
        }
      }

      if (requestSeqRef.current === seq) {
        setErrorMessage(gt("无法生成配对二维码，请确认本机服务与公网中继已启动。"));
        setIsLoading(false);
      }
    })();

    return () => {
      abortController.abort();
    };
  }, [createPairingCredential, gt, httpBaseUrl, primaryEnvironmentId, refreshTick]);

  const qrValue = pairing?.qrPayload || pairing?.pairingUrl || "";
  const relayBadge = relayStatus ? resolveRelayConnectionBadge(relayStatus) : null;

  return (
    <DialogPopup className="max-w-md" data-testid="connect-phone-dialog">
      <DialogHeader>
        <DialogTitle>
          <span className="flex items-center gap-2">
            <SmartphoneIcon aria-hidden className="size-4 text-muted-foreground" />
            <span>
              <T>连接手机</T>
            </span>
          </span>
        </DialogTitle>
        <DialogDescription>
          <T>打开 Botvis 手机 App 扫描下方二维码，即可免登录直连这台电脑。</T>
        </DialogDescription>
      </DialogHeader>

      <DialogPanel>
        <div className="space-y-4">
          {/* QR code card */}
          <div className="flex flex-col items-center gap-3 rounded-xl border border-border/70 bg-muted/20 p-4">
            {isLoading && !pairing ? (
              <div className="flex h-[204px] flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
                <Spinner size="md" />
                <span>
                  <T>正在生成配对二维码…</T>
                </span>
              </div>
            ) : errorMessage && !pairing ? (
              <div className="flex min-h-[168px] flex-col items-center justify-center gap-3 px-2 text-center">
                <QrCodeIcon aria-hidden className="size-8 text-muted-foreground/50" />
                <p className="text-xs text-destructive">{errorMessage}</p>
                <Button type="button" size="xs" variant="outline" onClick={handleRefresh}>
                  <RefreshCwIcon className="size-3" />
                  <span>
                    <T>重试</T>
                  </span>
                </Button>
              </div>
            ) : qrValue ? (
              <>
                <div className="relative rounded-xl bg-white p-3 shadow-xs ring-1 ring-black/5">
                  <QRCodeSvg
                    value={qrValue}
                    size={180}
                    level="M"
                    marginSize={1}
                    title={gt("Botvis 连接手机扫码二维码")}
                  />
                  {isLoading ? (
                    <div className="absolute inset-0 flex items-center justify-center rounded-xl bg-white/80">
                      <Spinner size="md" />
                    </div>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center justify-center gap-2 text-2xs text-muted-foreground">
                  {relayBadge ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-background px-2 py-0.5">
                      <ConnectionStatusDot
                        dotClassName={
                          relayBadge.tone === "connected"
                            ? "bg-success"
                            : relayBadge.tone === "connecting"
                              ? "bg-warning"
                              : relayBadge.tone === "error"
                                ? "bg-destructive"
                                : "bg-muted-foreground/40"
                        }
                      />
                      <span>
                        <T>
                          公网中继：<Var>{relayBadge.label}</Var>
                        </T>
                      </span>
                    </span>
                  ) : null}
                  {pairing?.expiresAt ? (
                    <span>
                      <T>
                        有效期至 <Var>{new Date(pairing.expiresAt).toLocaleTimeString()}</Var>
                      </T>
                    </span>
                  ) : null}
                </div>

                {pairing?.code ? (
                  <div className="flex w-full items-center justify-between gap-2 rounded-lg border border-border/70 bg-background px-2.5 py-1.5">
                    <div className="min-w-0">
                      <span className="block text-3xs text-muted-foreground">
                        <T>配对码</T>
                      </span>
                      <code className="block truncate font-mono text-xs font-semibold tracking-wider text-foreground">
                        {formatPairingCodeDisplay(pairing.code)}
                      </code>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => handleCopy(pairing.code, "code")}
                      >
                        {isCopied && lastCopiedKind === "code" ? (
                          <CheckIcon className="size-3 text-success" />
                        ) : (
                          <CopyIcon className="size-3" />
                        )}
                        <span>
                          {isCopied && lastCopiedKind === "code" ? gt("已复制") : gt("复制")}
                        </span>
                      </Button>
                      {pairing.pairingUrl ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost-muted"
                          aria-label={gt("复制配对链接")}
                          onClick={() => handleCopy(pairing.pairingUrl, "url")}
                        >
                          {isCopied && lastCopiedKind === "url" ? (
                            <CheckIcon className="size-3 text-success" />
                          ) : (
                            <LinkIcon className="size-3" />
                          )}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </>
            ) : null}
          </div>

          {/* Connected devices list inside dialog for immediate post-scan feedback */}
          {connectedDevices.length > 0 ? (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between px-0.5">
                <span className="text-xs font-medium text-foreground">
                  <T>
                    已连接设备 (<Var>{connectedDevices.length}</Var>)
                  </T>
                </span>
              </div>
              <div className="divide-y divide-border/60 rounded-lg border border-border/70 bg-background/60">
                {connectedDevices.map((device) => {
                  const isRevoking = revokingDeviceId === device.sessionId;
                  return (
                    <div
                      key={device.sessionId}
                      className="flex items-center gap-2.5 px-2.5 py-2 text-xs"
                    >
                      <ConnectedDeviceIcon
                        deviceType={device.deviceType}
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate font-medium text-foreground">
                            {device.label}
                          </span>
                        </div>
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
                      {device.source === "gateway" || canRevokeUpstream ? (
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="ghost-destructive"
                          disabled={isRevoking}
                          aria-label={gt("移除设备 {label}", { label: device.label })}
                          onClick={() => onRevokeDevice(device)}
                          className="shrink-0"
                        >
                          {isRevoking ? <Spinner size="xs" /> : <Trash2Icon className="size-3.5" />}
                        </Button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      </DialogPanel>

      <DialogFooter variant="bare" className="sm:justify-between">
        <Button
          type="button"
          size="sm"
          variant="ghost-muted"
          onClick={() => {
            onOpenChange(false);
            onOpenRelaySettings();
          }}
        >
          <GlobeIcon className="size-3.5" />
          <span>
            <T>公网中继设置</T>
          </span>
        </Button>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isLoading}
            onClick={handleRefresh}
          >
            <RefreshCwIcon className={cn("size-3.5", isLoading && "animate-spin")} />
            <span>
              <T>刷新二维码</T>
            </span>
          </Button>
          <Button type="button" size="sm" onClick={() => onOpenChange(false)}>
            <T>完成</T>
          </Button>
        </div>
      </DialogFooter>
    </DialogPopup>
  );
}
