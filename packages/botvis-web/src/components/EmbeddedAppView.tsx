import { useEffect, useRef, useState } from "react";
import {
  ArrowLeftIcon,
  ExternalLinkIcon,
  PlayIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  SparklesIcon,
} from "lucide-react";
import type { ManagedSystem } from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { managedAppUrl, openManagedApp } from "./managedAppLaunch.ts";
import { useBotvisApi, useBotvisBaseUrl, useBotvisStore } from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { createClientBridgeResponse, validateClientBridgeMessage } from "./botvisBridge.logic.ts";
import {
  buildEmbeddedAppRefreshMessage,
  formatEmbeddedAppSendToAiPrompt,
  parseEmbeddedAppSendToAiMessage,
} from "./EmbeddedAppView.logic.ts";

export interface EmbeddedAppViewProps {
  readonly system: ManagedSystem;
  readonly onBack?: (() => void) | undefined;
  readonly onSendToAi?: ((prompt: string, autoSend: boolean) => void) | undefined;
  readonly onSystemChanged?: (() => void) | undefined;
}

export function EmbeddedAppView({
  system,
  onBack,
  onSendToAi,
  onSystemChanged,
}: EmbeddedAppViewProps) {
  const t = useBotvisText();
  const api = useBotvisApi();
  const { lastEvent } = useBotvisStore();
  const botvisBaseUrl = useBotvisBaseUrl();
  const isZh = t("en", "zh") === "zh";
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [lastBridgeNotice, setLastBridgeNotice] = useState<string | null>(null);

  const normalizedBase = botvisBaseUrl.replace(/\/+$/, "");
  const resolvedProxyUrl = normalizedBase
    ? `${normalizedBase}${system.proxyBasePath}/`
    : `${system.proxyBasePath}/`;
  const expectedIframeOrigin = (() => {
    try {
      return new URL(resolvedProxyUrl, window.location.origin).origin;
    } catch {
      return window.location.origin;
    }
  })();
  const [launch, setLaunch] = useState<{ url: string; nonce: number; src: string } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mints a scoped desktop app launch URL from the local gateway endpoint for the mounted iframe
  useEffect(() => {
    if (system.status !== "running") return;
    let active = true;
    void managedAppUrl(botvisBaseUrl, system.proxyBasePath)
      .then((src) => {
        if (active) setLaunch({ url: resolvedProxyUrl, nonce: reloadNonce, src });
      })
      .catch((error: unknown) => {
        if (active) setLaunch({ url: resolvedProxyUrl, nonce: reloadNonce, src: "" });
        if (active) setStartError(String(error));
      });
    return () => {
      active = false;
    };
  }, [botvisBaseUrl, system.proxyBasePath, system.status, resolvedProxyUrl, reloadNonce]);
  const iframeSrc =
    launch?.url === resolvedProxyUrl && launch.nonce === reloadNonce ? launch.src : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to same-origin window postMessage events from the mounted iframe (send-to-ai + controlled botvisBridge)
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!iframeRef.current?.contentWindow || event.source !== iframeRef.current.contentWindow) {
        return;
      }

      // 1. Legacy/direct send-to-ai message
      const parsed = parseEmbeddedAppSendToAiMessage({
        eventOrigin: event.origin,
        expectedOrigin: expectedIframeOrigin,
        data: event.data,
        expectedAppSlug: system.slug,
      });
      if (parsed) {
        const prompt = formatEmbeddedAppSendToAiPrompt(parsed, isZh);
        onSendToAi?.(prompt, Boolean(parsed.autoSend));
        setLastBridgeNotice(
          isZh
            ? `已将 ${parsed.records?.length ?? 0} 条记录发送到右侧 AI 对话`
            : `Sent ${parsed.records?.length ?? 0} record(s) to Bot chat`,
        );
        return;
      }

      // 2. Controlled sandbox botvisBridge request (whitelisted capabilities & same-system /mcp only)
      const rawData = event.data;
      if (
        !rawData ||
        typeof rawData !== "object" ||
        Array.isArray(rawData) ||
        (rawData as Record<string, unknown>).type !== "botvis:bridge-request"
      ) {
        return;
      }
      const rawRec = rawData as Record<string, unknown>;
      const reqId = typeof rawRec.requestId === "string" ? rawRec.requestId : "unknown";
      const validation = validateClientBridgeMessage({
        eventOrigin: event.origin,
        expectedOrigin: expectedIframeOrigin,
        data: rawData,
        expectedAppSlug: system.slug,
      });
      const replyTarget = iframeRef.current?.contentWindow;

      if (!validation.allowed || !validation.request) {
        const denied = createClientBridgeResponse({
          requestId: reqId,
          appSlug: system.slug,
          ok: false,
          code: validation.code ?? "forbidden_privilege",
          error: validation.reason ?? "Bridge request denied by sandbox policy",
        });
        replyTarget?.postMessage(denied, expectedIframeOrigin);
        setLastBridgeNotice(
          isZh
            ? `安全沙盒已拦截越权桥接请求：${validation.reason ?? validation.code}`
            : `Sandbox blocked bridge request: ${validation.reason ?? validation.code}`,
        );
        return;
      }

      const bridgeReq = validation.request;
      if (bridgeReq.action === "send_to_ai") {
        const payload = bridgeReq.payload ?? {};
        const prompt = formatEmbeddedAppSendToAiPrompt(
          {
            type: "botvis:send-to-ai",
            appSlug: system.slug,
            prompt: typeof payload.prompt === "string" ? payload.prompt : undefined,
            summary: typeof payload.summary === "string" ? payload.summary : undefined,
            records: Array.isArray(payload.records)
              ? (payload.records as Array<Record<string, unknown>>)
              : undefined,
            autoSend: Boolean(payload.autoSend),
          },
          isZh,
        );
        onSendToAi?.(prompt, Boolean(payload.autoSend));
        replyTarget?.postMessage(
          createClientBridgeResponse({
            requestId: bridgeReq.requestId,
            appSlug: system.slug,
            ok: true,
            data: { dispatched: true },
          }),
          expectedIframeOrigin,
        );
        setLastBridgeNotice(
          isZh ? "已通过 botvisBridge 发送至 AI 对话" : "Dispatched to AI chat via botvisBridge",
        );
        return;
      }

      void api
        .callManagedSystemBridge(system.id, {
          requestId: bridgeReq.requestId,
          appSlug: system.slug,
          action: bridgeReq.action,
          payload: bridgeReq.payload,
        })
        .then((res) => {
          replyTarget?.postMessage(
            createClientBridgeResponse({
              requestId: bridgeReq.requestId,
              appSlug: system.slug,
              ok: res.ok,
              data: res.data,
              error: res.error,
              code: res.code,
            }),
            expectedIframeOrigin,
          );
          if (
            bridgeReq.action === "capability.estimate" &&
            res.ok &&
            res.data &&
            typeof res.data === "object"
          ) {
            const credits = (res.data as { estimatedCredits?: number }).estimatedCredits;
            setLastBridgeNotice(
              isZh
                ? `botvisBridge 预估积分：约 ${credits ?? "?"} 积分`
                : `botvisBridge estimated ~${credits ?? "?"} credits`,
            );
          } else if (bridgeReq.action === "capability.invoke" && res.ok) {
            setLastBridgeNotice(
              isZh
                ? "已通过受控沙盒调用官方积分能力"
                : "Invoked official capability via sandbox bridge",
            );
          }
        })
        .catch((err) => {
          replyTarget?.postMessage(
            createClientBridgeResponse({
              requestId: bridgeReq.requestId,
              appSlug: system.slug,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            }),
            expectedIframeOrigin,
          );
        });
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [api, expectedIframeOrigin, isZh, onSendToAi, system.id, system.slug]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dispatches imperative refresh postMessage to the mounted same-origin iframe
  useEffect(() => {
    if (
      lastEvent?.type !== "managed_system.data_changed" ||
      lastEvent.payload.appSlug !== system.slug
    )
      return;
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    const msg = buildEmbeddedAppRefreshMessage(system.slug, {
      toolName:
        typeof lastEvent.payload.toolName === "string" ? lastEvent.payload.toolName : undefined,
      reason: "mcp_mutation",
    });
    win.postMessage(msg, expectedIframeOrigin);
  }, [expectedIframeOrigin, lastEvent, system.slug]);

  return (
    <div
      className="flex min-h-0 flex-1 flex-col bg-background"
      data-botvis-embedded-app-view={system.slug}
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/70 px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {onBack ? (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={t("Back to systems", "返回关联系统列表")}
              onClick={onBack}
            >
              <ArrowLeftIcon className="size-3.5" />
            </Button>
          ) : null}
          <span className="truncate text-xs font-semibold text-foreground">{system.name}</span>
          <Badge variant="outline" size="sm">
            {system.schemaName}
          </Badge>
          <Badge variant="outline" size="sm" className="gap-1">
            <ShieldCheckIcon className="size-2.5 text-emerald-500" />
            botvisBridge
          </Badge>
          {system.discoveredTools.length > 0 ? (
            <Badge variant="secondary" size="sm">
              MCP · {system.discoveredTools.length}
            </Badge>
          ) : null}
        </div>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            title={t("Reload embedded view", "刷新内嵌界面")}
            onClick={() => {
              const win = iframeRef.current?.contentWindow;
              if (win) {
                win.postMessage(
                  buildEmbeddedAppRefreshMessage(system.slug, { reason: "manual_reload" }),
                  window.location.origin,
                );
              }
              setStartError(null);
              setReloadNonce((n) => n + 1);
            }}
          >
            <RefreshCwIcon className="size-3.5" />
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            title={t("Open in browser tab", "在新标签页打开")}
            onClick={() => {
              void openManagedApp(botvisBaseUrl, system.proxyBasePath).catch((error: unknown) =>
                setStartError(String(error)),
              );
            }}
          >
            <ExternalLinkIcon className="size-3.5" />
          </Button>
        </div>
      </div>

      {lastBridgeNotice ? (
        <div className="flex shrink-0 items-center gap-1.5 border-b border-border/60 bg-primary/6 px-3 py-1 text-[11px] text-primary">
          <SparklesIcon className="size-3 shrink-0" />
          <span className="truncate">{lastBridgeNotice}</span>
        </div>
      ) : null}

      {system.status !== "running" ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-xs text-muted-foreground">
          <p className="font-medium text-foreground">
            {t("System is not running", "该关联系统尚未运行")}
          </p>
          <p>
            {t(
              "Start the system first to open its embedded management UI.",
              "请先启动该系统后再打开内嵌管理界面。",
            )}
          </p>
          {startError || system.lastError ? (
            <p className="max-w-md rounded-md border border-destructive/30 bg-destructive/8 px-3 py-1.5 text-[11px] text-destructive">
              {startError ?? system.lastError}
            </p>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="default"
            disabled={starting}
            onClick={() => {
              setStarting(true);
              setStartError(null);
              void api
                .startManagedSystem(system.id)
                .then(() => {
                  onSystemChanged?.();
                  setReloadNonce((n) => n + 1);
                })
                .catch((err) => {
                  setStartError(err instanceof Error ? err.message : String(err));
                })
                .finally(() => setStarting(false));
            }}
          >
            <PlayIcon className="size-3.5" />
            {starting ? t("Starting...", "正在启动...") : t("Start System", "启动系统")}
          </Button>
        </div>
      ) : iframeSrc === null ? null : !iframeSrc || startError ? (
        <button
          type="button"
          onClick={() => {
            setStartError(null);
            setReloadNonce((n) => n + 1);
          }}
        >
          {startError} · {t("Retry", "重试")}
        </button>
      ) : (
        <iframe
          ref={iframeRef}
          title={system.name}
          src={iframeSrc}
          // oxlint-disable-next-line react/iframe-missing-sandbox -- same-origin reverse-proxied Golden App requires both scripts and same-origin fetch/postMessage
          sandbox="allow-same-origin allow-scripts allow-forms allow-downloads allow-popups"
          className="min-h-0 w-full flex-1 border-0 bg-background"
          data-botvis-embedded-app-iframe={system.slug}
        />
      )}
    </div>
  );
}
