import { type EnvironmentId } from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  CheckIcon,
  CopyIcon,
  GlobeIcon,
  LaptopIcon,
  QrCodeIcon,
  RefreshCwIcon,
  SmartphoneIcon,
  TabletIcon,
  Trash2Icon,
} from "lucide-react";
import { memo, useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import { ConnectionStatusDot } from "../ConnectionStatusDot";
import {
  formatPairingCodeDisplay,
  resolveRelayConnectionBadge,
} from "../settings/RemoteRelayCard.logic";
import { useRemotePairingSession } from "../settings/useRemotePairingSession";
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
import { type ConnectedDeviceItem } from "./SidebarHostSwitcher.logic";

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
  const resolveMessage = useMessages();
  const [lastCopiedKind, setLastCopiedKind] = useState<"code" | "url" | null>(null);

  const {
    pairing,
    relayStatus,
    isLoading,
    errorMessage,
    refresh: handleRefresh,
  } = useRemotePairingSession({
    active: true,
    httpBaseUrl,
    primaryEnvironmentId,
    unavailableErrorMessage: gt("无法生成配对二维码，请确认本机服务与公网中继已启动。"),
    fallbackErrorAction: "生成配对二维码",
  });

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

  const qrValue = pairing?.qrPayload || pairing?.pairingUrl || "";
  const relayBadge = relayStatus ? resolveRelayConnectionBadge(relayStatus, resolveMessage) : null;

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

                {pairing?.code || pairing?.pairingUrl ? (
                  <div className="w-full space-y-2">
                    {pairing.code ? (
                      <div className="flex w-full items-center justify-between gap-2 rounded-lg border border-border/70 bg-background px-2.5 py-2">
                        <div className="min-w-0">
                          <span className="block text-3xs text-muted-foreground">
                            <T>配对码</T>
                          </span>
                          <code className="block truncate font-mono text-xs font-semibold tracking-wider text-foreground">
                            {formatPairingCodeDisplay(pairing.code)}
                          </code>
                        </div>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          className="shrink-0"
                          onClick={() => handleCopy(pairing.code, "code")}
                        >
                          {isCopied && lastCopiedKind === "code" ? (
                            <CheckIcon className="size-3 text-success" />
                          ) : (
                            <CopyIcon className="size-3" />
                          )}
                          <span>
                            {isCopied && lastCopiedKind === "code"
                              ? gt("已复制")
                              : gt("复制配对码")}
                          </span>
                        </Button>
                      </div>
                    ) : null}

                    {pairing.pairingUrl ? (
                      <div className="flex w-full items-center justify-between gap-2 rounded-lg border border-border/70 bg-background px-2.5 py-2">
                        <div className="min-w-0">
                          <span className="block text-3xs text-muted-foreground">
                            <T>配对链接</T>
                          </span>
                          <code className="block truncate font-mono text-2xs text-muted-foreground">
                            {pairing.pairingUrl}
                          </code>
                        </div>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          className="shrink-0"
                          onClick={() => handleCopy(pairing.pairingUrl, "url")}
                        >
                          {isCopied && lastCopiedKind === "url" ? (
                            <CheckIcon className="size-3 text-success" />
                          ) : (
                            <CopyIcon className="size-3" />
                          )}
                          <span>
                            {isCopied && lastCopiedKind === "url" ? gt("已复制") : gt("复制链接")}
                          </span>
                        </Button>
                      </div>
                    ) : null}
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
