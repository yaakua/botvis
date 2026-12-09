import {
  CheckIcon,
  CopyIcon,
  GlobeIcon,
  QrCodeIcon,
  RefreshCwIcon,
  RadioIcon,
  ZapIcon,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { cn } from "../../lib/utils";
import { useEnvironmentHttpBaseUrl, usePrimaryEnvironmentId } from "../../state/environments";
import { ConnectionStatusDot } from "../ConnectionStatusDot";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { QRCodeSvg } from "../ui/qr-code";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import {
  classifyRelayLatency,
  formatPairingCodeDisplay,
  formatRelayLatency,
  parseRemotePairingResult,
  parseRemoteRelayStatus,
  resolveRelayApiUrl,
  resolveRelayConnectionBadge,
  resolveRelayRegionLabel,
  sortRelayNodes,
  type RemotePairingResult,
  type RemoteRelayMode,
  type RemoteRelayStatus,
} from "./RemoteRelayCard.logic";

const DEFAULT_REGION_CHOICES = [
  { region: "cn", label: "中国 (CN)" },
  { region: "hk", label: "香港 (HK)" },
  { region: "global", label: "海外 (Global)" },
] as const;

function latencyToneClassName(tone: ReturnType<typeof classifyRelayLatency>): string {
  switch (tone) {
    case "good":
      return "text-success";
    case "fair":
      return "text-warning";
    case "slow":
      return "text-destructive";
    default:
      return "text-muted-foreground";
  }
}

function badgeDotClassName(tone: ReturnType<typeof resolveRelayConnectionBadge>["tone"]): string {
  switch (tone) {
    case "connected":
      return "bg-success";
    case "connecting":
      return "bg-warning";
    case "error":
      return "bg-destructive";
    default:
      return "bg-muted-foreground/40";
  }
}

export function RemoteRelayCard() {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const httpBaseUrl = useEnvironmentHttpBaseUrl(primaryEnvironmentId);

  const [status, setStatus] = useState<RemoteRelayStatus | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isUnavailable, setIsUnavailable] = useState(false);
  const [isSwitching, setIsSwitching] = useState(false);
  const [isProbing, setIsProbing] = useState(false);
  const [isCreatingPairing, setIsCreatingPairing] = useState(false);
  const [pairing, setPairing] = useState<RemotePairingResult | null>(null);
  const [customUrl, setCustomUrl] = useState("");
  const [showCustomInput, setShowCustomInput] = useState(false);

  const { copyToClipboard, isCopied } = useCopyToClipboard<{ kind: "url" | "code" | "public" }>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "复制失败",
          description: error.message,
        }),
      );
    },
  });
  const [lastCopiedKind, setLastCopiedKind] = useState<"url" | "code" | "public" | null>(null);

  const handleCopy = (value: string, kind: "url" | "code" | "public") => {
    setLastCopiedKind(kind);
    copyToClipboard(value, { kind });
  };

  const fetchStatus = useCallback(
    async (silent = false) => {
      if (!silent) setIsLoading(true);
      try {
        const response = await fetch(
          resolveRelayApiUrl(httpBaseUrl, "/api/botvis/v1/remote/status"),
          {
            method: "GET",
            headers: { Accept: "application/json" },
          },
        );
        if (!response.ok) {
          setIsUnavailable(true);
          setStatus(null);
          return;
        }
        const data: unknown = await response.json();
        const parsed = parseRemoteRelayStatus(data);
        setStatus(parsed);
        setIsUnavailable(parsed === null);
      } catch {
        setIsUnavailable(true);
        setStatus(null);
      } finally {
        setIsLoading(false);
      }
    },
    [httpBaseUrl],
  );

  useEffect(() => {
    void fetchStatus(false);
  }, [fetchStatus]);

  const handleSelectRelay = async (payload: {
    mode: RemoteRelayMode;
    region?: string;
    customUrl?: string;
  }) => {
    setIsSwitching(true);
    try {
      const response = await fetch(
        resolveRelayApiUrl(httpBaseUrl, "/api/botvis/v1/remote/relay/select"),
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            mode: payload.mode,
            region: payload.region ?? status?.selectedRegion ?? "",
            ...(payload.customUrl ? { customUrl: payload.customUrl } : {}),
          }),
        },
      );
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const data: unknown = await response.json();
      const parsed = parseRemoteRelayStatus(data);
      if (parsed) {
        setStatus(parsed);
        setIsUnavailable(false);
      } else {
        await fetchStatus(true);
      }
      toastManager.add({
        type: "success",
        title: payload.mode === "auto" ? "已切换为自动优选线路" : "已切换公网中继线路",
      });
    } catch (error) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "切换中继线路失败",
          description: error instanceof Error ? error.message : "请确认本机服务正在运行",
        }),
      );
    } finally {
      setIsSwitching(false);
    }
  };

  const handleProbe = async () => {
    setIsProbing(true);
    try {
      const response = await fetch(
        resolveRelayApiUrl(httpBaseUrl, "/api/botvis/v1/remote/relay/probe"),
        {
          method: "POST",
          headers: { Accept: "application/json" },
        },
      );
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const data: unknown = await response.json();
      const parsed = parseRemoteRelayStatus(data);
      if (parsed) {
        setStatus(parsed);
        setIsUnavailable(false);
      } else {
        await fetchStatus(true);
      }
    } catch (error) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "节点测速失败",
          description: error instanceof Error ? error.message : "请稍后重试",
        }),
      );
    } finally {
      setIsProbing(false);
    }
  };

  const handleCreatePairing = async () => {
    setIsCreatingPairing(true);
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
        },
      );
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const data: unknown = await response.json();
      const parsed = parseRemotePairingResult(data);
      if (!parsed) {
        throw new Error("未返回有效的配对信息");
      }
      setPairing(parsed);
    } catch (error) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "生成免登录扫码绑定失败",
          description: error instanceof Error ? error.message : "请确认公网中继已连接",
        }),
      );
    } finally {
      setIsCreatingPairing(false);
    }
  };

  const badge = resolveRelayConnectionBadge(status);
  const sortedNodes = sortRelayNodes(status?.nodes ?? [], status?.activeNode?.id);
  const activeRegion = status?.selectedRegion ?? status?.activeNode?.region ?? null;
  const qrValue = pairing?.qrPayload || pairing?.pairingUrl || "";

  return (
    <SettingsSection
      id="public-relay-pairing"
      title="公网中继与免登录扫码绑定"
      icon={<GlobeIcon aria-hidden className="size-4" />}
      headerAction={
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            disabled={isLoading || isProbing || isUnavailable}
            onClick={() => void handleProbe()}
          >
            <RefreshCwIcon className={cn("size-3", isProbing && "animate-spin")} />
            <span>{isProbing ? "测速中…" : "重新测速"}</span>
          </Button>
        </div>
      }
    >
      {/* Status & public URL row */}
      <SettingsRow
        title={
          <span className="inline-flex items-center gap-2">
            <ConnectionStatusDot
              dotClassName={badgeDotClassName(badge.tone)}
              pingClassName={badge.tone === "connecting" ? "bg-warning/60 duration-2000" : null}
            />
            <span>中继连接状态</span>
            <span className="rounded-full border border-border/70 bg-muted/40 px-2 py-0.5 text-2xs font-medium text-muted-foreground">
              {isLoading ? "加载中…" : isUnavailable ? "未检测到服务" : badge.label}
            </span>
          </span>
        }
        description={
          isLoading
            ? "正在读取本机内置公网中继状态…"
            : isUnavailable
              ? "当前后端未启用内置公网中继接口，局域网或 Tailscale 直连仍可正常使用。"
              : status?.publicUrl
                ? `公网转发地址：${status.publicUrl}`
                : status?.error
                  ? status.error
                  : "无需登录账号，内置加密隧道自动穿透公网，供手机与另一台电脑扫码直连。"
        }
        control={
          status?.publicUrl ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => handleCopy(status.publicUrl!, "public")}
            >
              {isCopied && lastCopiedKind === "public" ? (
                <CheckIcon className="size-3 text-success" />
              ) : (
                <CopyIcon className="size-3" />
              )}
              <span>{isCopied && lastCopiedKind === "public" ? "已复制地址" : "复制地址"}</span>
            </Button>
          ) : isUnavailable ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={isLoading}
              onClick={() => void fetchStatus(false)}
            >
              <RefreshCwIcon className="size-3" />
              <span>重试</span>
            </Button>
          ) : null
        }
      />

      {/* Mode & multi-region node selector */}
      {!isUnavailable ? (
        <SettingsRow
          title="中继线路模式"
          description={
            status?.mode === "manual"
              ? "手动指定节点连接，切换后隧道会自动重连。"
              : "自动并发测速并优选延迟最低的可用节点。"
          }
          control={
            <div
              role="tablist"
              aria-label="中继线路模式"
              className="inline-flex items-center rounded-md border border-border/70 bg-muted/30 p-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={status?.mode !== "manual"}
                disabled={isSwitching}
                onClick={() => void handleSelectRelay({ mode: "auto" })}
                className={cn(
                  "inline-flex h-7 cursor-pointer items-center gap-1 rounded-sm px-2.5 text-xs transition-colors",
                  status?.mode !== "manual"
                    ? "bg-background font-medium text-foreground shadow-2xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <ZapIcon className="size-3" />
                <span>自动优选</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={status?.mode === "manual"}
                disabled={isSwitching}
                onClick={() =>
                  void handleSelectRelay({
                    mode: "manual",
                    region: activeRegion ?? sortedNodes[0]?.region ?? "hk",
                  })
                }
                className={cn(
                  "inline-flex h-7 cursor-pointer items-center gap-1 rounded-sm px-2.5 text-xs transition-colors",
                  status?.mode === "manual"
                    ? "bg-background font-medium text-foreground shadow-2xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <RadioIcon className="size-3" />
                <span>手动选线</span>
              </button>
            </div>
          }
        >
          <div className="mt-2.5 space-y-2 pb-2">
            <div className="grid gap-2 sm:grid-cols-3">
              {(sortedNodes.length > 0
                ? sortedNodes
                : DEFAULT_REGION_CHOICES.map((choice) => ({
                    id: choice.region,
                    region: choice.region,
                    label: choice.label,
                    url: "",
                    latencyMs: null,
                    status: "unknown",
                  }))
              ).map((node) => {
                const isSelected =
                  status?.activeNode?.id === node.id ||
                  (status?.mode === "manual" && activeRegion === node.region);
                const tone = classifyRelayLatency(node.latencyMs, node.status);
                return (
                  <button
                    key={node.id}
                    type="button"
                    disabled={isSwitching}
                    onClick={() =>
                      void handleSelectRelay({
                        mode: "manual",
                        region: node.region,
                      })
                    }
                    className={cn(
                      "flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      isSelected
                        ? "border-primary/50 bg-primary/5"
                        : "border-border/70 bg-background/60 hover:bg-muted/40",
                    )}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium text-foreground">
                          {resolveRelayRegionLabel(node.region, node.label)}
                        </span>
                        {isSelected ? (
                          <CheckIcon className="size-3 shrink-0 text-primary" />
                        ) : null}
                      </div>
                      <span className="block truncate text-2xs text-muted-foreground uppercase">
                        {node.region}
                      </span>
                    </div>
                    <span
                      className={cn(
                        "shrink-0 font-mono text-xs tabular-nums",
                        latencyToneClassName(tone),
                      )}
                    >
                      {formatRelayLatency(node.latencyMs, node.status)}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <button
                type="button"
                onClick={() => setShowCustomInput((open) => !open)}
                className="cursor-pointer text-2xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              >
                {showCustomInput ? "收起自建中继节点" : "使用自建中继节点 URL…"}
              </button>
              {showCustomInput ? (
                <div className="flex w-full items-center gap-2 pt-1">
                  <Input
                    value={customUrl}
                    onChange={(event) => setCustomUrl(event.target.value)}
                    placeholder="https://relay.example.com"
                    disabled={isSwitching}
                    spellCheck={false}
                    className="h-8 flex-1 text-xs"
                  />
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={isSwitching || customUrl.trim().length === 0}
                    onClick={() =>
                      void handleSelectRelay({
                        mode: "manual",
                        region: "custom",
                        customUrl: customUrl.trim(),
                      })
                    }
                  >
                    应用
                  </Button>
                </div>
              ) : null}
            </div>
          </div>
        </SettingsRow>
      ) : null}

      {/* Login-free QR pairing row */}
      <SettingsRow
        title="手机扫码 / 双电脑免登录绑定"
        description="生成一次性配对二维码与 16 位配对码。手机端直接扫码，或在另一台电脑的“连接另一台电脑”弹窗中粘贴配对链接即可共享会话。"
        control={
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isCreatingPairing || isUnavailable}
            onClick={() => void handleCreatePairing()}
          >
            {isCreatingPairing ? (
              <Spinner size="sm" />
            ) : (
              <QrCodeIcon className="size-3.5" />
            )}
            <span>{pairing ? "刷新二维码" : "生成扫码绑定"}</span>
          </Button>
        }
      >
        {pairing ? (
          <div className="mt-3 mb-2 flex flex-col gap-4 rounded-lg border border-border/70 bg-muted/20 p-3.5 sm:flex-row sm:items-center">
            {qrValue ? (
              <div className="flex shrink-0 items-center justify-center self-center rounded-lg bg-white p-2.5 shadow-xs sm:self-auto">
                <QRCodeSvg
                  value={qrValue}
                  size={148}
                  level="M"
                  marginSize={1}
                  title="Botvis 免登录扫码绑定二维码"
                />
              </div>
            ) : null}
            <div className="min-w-0 flex-1 space-y-2.5">
              {pairing.code ? (
                <div>
                  <span className="block text-2xs font-medium text-muted-foreground">
                    16 位配对码
                  </span>
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <code className="rounded-md border border-border/70 bg-background px-2.5 py-1 font-mono text-sm font-semibold tracking-wider text-foreground">
                      {formatPairingCodeDisplay(pairing.code)}
                    </code>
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
                      <span>{isCopied && lastCopiedKind === "code" ? "已复制" : "复制配对码"}</span>
                    </Button>
                  </div>
                </div>
              ) : null}

              {pairing.pairingUrl ? (
                <div>
                  <span className="block text-2xs font-medium text-muted-foreground">
                    配对链接（供另一台电脑粘贴）
                  </span>
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <code className="max-w-full truncate rounded-md border border-border/70 bg-background px-2 py-1 font-mono text-2xs text-muted-foreground">
                      {pairing.pairingUrl}
                    </code>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => handleCopy(pairing.pairingUrl, "url")}
                    >
                      {isCopied && lastCopiedKind === "url" ? (
                        <CheckIcon className="size-3 text-success" />
                      ) : (
                        <CopyIcon className="size-3" />
                      )}
                      <span>
                        {isCopied && lastCopiedKind === "url" ? "已复制链接" : "复制配对链接"}
                      </span>
                    </Button>
                  </div>
                </div>
              ) : null}

              {pairing.expiresAt ? (
                <p className="text-2xs text-muted-foreground">
                  有效期至：{new Date(pairing.expiresAt).toLocaleTimeString()}
                </p>
              ) : null}
            </div>
          </div>
        ) : null}
      </SettingsRow>
    </SettingsSection>
  );
}
