import { useEffect, useRef, useState } from "react";
import {
  AppWindowIcon,
  ArrowLeftIcon,
  ExternalLinkIcon,
  PlayIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  SparklesIcon,
} from "lucide-react";
import type { ManagedSystem } from "@botvis/contracts";

import { ManagedAppFailure, useManagedAppStart } from "./ManagedAppLauncher.tsx";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { checkManagedAppEntry, managedAppUrl, openManagedApp } from "./managedAppLaunch.ts";
import {
  useBotvisApi,
  useBotvisBaseUrl,
  useBotvisEnvironmentFetch,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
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
  readonly onOpenNewWindow?: (() => void) | undefined;
  readonly onSendToAi?: ((prompt: string, autoSend: boolean) => void) | undefined;
  readonly onSystemChanged?: (() => void) | undefined;
}

export function EmbeddedAppView({
  system: snapshot,
  onBack,
  onOpenNewWindow,
  onSendToAi,
  onSystemChanged,
}: EmbeddedAppViewProps) {
  const t = useBotvisText();
  const api = useBotvisApi();
  const { lastEvent } = useBotvisStore();
  const botvisBaseUrl = useBotvisBaseUrl();
  const environmentFetch = useBotvisEnvironmentFetch();
  const isZh = t("en", "zh") === "zh";
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const {
    system,
    busy,
    failure,
    start: startApp,
    clearAttempt,
  } = useManagedAppStart(snapshot, onSystemChanged);
  const [openError, setOpenError] = useState<string | null>(null);
  const [lastBridgeNotice, setLastBridgeNotice] = useState<string | null>(null);

  const normalizedBase = botvisBaseUrl.replace(/\/+$/, "");
  const resolvedProxyUrl = normalizedBase
    ? `${normalizedBase}${system.proxyBasePath}/`
    : `${system.proxyBasePath}/`;
  const [launch, setLaunch] = useState<{
    url: string;
    nonce: number;
    startedAt: string | null;
    result: "ready" | "unauthorized" | "unavailable" | "failed";
    src?: string;
    error?: string;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- obtain the scoped URL and verify the app before navigating the iframe
  useEffect(() => {
    if (system.status !== "running") return;
    const controller = new AbortController();
    const { signal } = controller;
    const open = async () => {
      const request = { url: resolvedProxyUrl, nonce: reloadNonce, startedAt: system.startedAt };
      try {
        const src = await managedAppUrl(botvisBaseUrl, system.proxyBasePath, {
          fetchImpl: environmentFetch,
        });
        if (signal.aborted) return;
        const result = await checkManagedAppEntry(src, signal);
        if (!signal.aborted) setLaunch({ ...request, result, src });
      } catch (error) {
        if (!signal.aborted)
          setLaunch({
            ...request,
            result:
              error instanceof DOMException && error.name === "NotAllowedError"
                ? "unauthorized"
                : "failed",
            error: String(error),
          });
      }
    };
    void open();
    return () => controller.abort();
  }, [
    botvisBaseUrl,
    environmentFetch,
    system.proxyBasePath,
    system.status,
    system.startedAt,
    resolvedProxyUrl,
    reloadNonce,
  ]);
  const current =
    system.status === "running" &&
    launch?.url === resolvedProxyUrl &&
    launch.startedAt === system.startedAt &&
    launch.nonce === reloadNonce
      ? launch
      : null;
  const expectedIframeOrigin = (() => {
    try {
      return new URL(current?.src ?? resolvedProxyUrl, window.location.origin).origin;
    } catch {
      return window.location.origin;
    }
  })();
  const running = system.status === "running";
  const retry = () => {
    clearAttempt();
    setOpenError(null);
    setReloadNonce((n) => n + 1);
  };
  const start = async () => {
    setOpenError(null);
    const updated = await startApp();
    if (running && updated?.status === "running" && updated.startedAt === system.startedAt) retry();
  };
  const unauthorized = current?.result === "unauthorized";
  const preferStart = !running || current?.result === "unavailable";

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
          <span className="hidden sm:inline-flex">
            <Badge variant="outline" size="sm">
              {system.schemaName}
            </Badge>
          </span>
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
            disabled={busy}
            title={t("Reload embedded view", "刷新内嵌界面")}
            onClick={() => {
              if (!running) onSystemChanged?.();
              const win = iframeRef.current?.contentWindow;
              if (win) {
                win.postMessage(
                  buildEmbeddedAppRefreshMessage(system.slug, { reason: "manual_reload" }),
                  expectedIframeOrigin,
                );
              }
              retry();
            }}
          >
            <RefreshCwIcon className="size-3.5" />
          </Button>
          {onOpenNewWindow ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!running || busy}
              title={t("Open in new window", "在新窗口打开")}
              onClick={onOpenNewWindow}
            >
              <AppWindowIcon className="size-3" />
              <span>{t("New Window", "新开窗口")}</span>
            </Button>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={!running || busy}
            title={t("Open in browser", "在浏览器打开")}
            onClick={() => {
              setOpenError(null);
              void openManagedApp(botvisBaseUrl, system.proxyBasePath, {
                fetchImpl: environmentFetch,
              }).catch((error: unknown) => setOpenError(String(error)));
            }}
          >
            <ExternalLinkIcon className="size-3" />
            <span>{t("Open in Browser", "在浏览器打开")}</span>
          </Button>
        </div>
      </div>

      {lastBridgeNotice ? (
        <div className="flex shrink-0 items-center gap-1.5 border-b border-border/60 bg-primary/6 px-3 py-1 text-[11px] text-primary">
          <SparklesIcon className="size-3 shrink-0" />
          <span className="truncate">{lastBridgeNotice}</span>
        </div>
      ) : null}

      {failure ? (
        <div className="flex min-h-0 flex-1 overflow-auto p-4 scrollbar-gutter-both">
          <div className="m-auto w-full max-w-md rounded-xl border border-border bg-card p-4">
            <ManagedAppFailure failure={failure} onRetry={() => void start()} />
          </div>
        </div>
      ) : running && !current ? (
        <div role="status" className="m-auto text-xs text-muted-foreground">
          {t("Opening app…", "正在打开应用…")}
        </div>
      ) : !running || current?.result !== "ready" || openError ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-xs text-muted-foreground">
          <p role="status" className="font-medium text-foreground">
            {busy
              ? t("Starting app…", "正在启动应用…")
              : !running
                ? t("App is not running", "应用尚未运行")
                : unauthorized
                  ? t("App authorization failed", "应用访问认证失败")
                  : t("Could not open app", "暂时无法打开应用")}
          </p>
          {unauthorized && running ? (
            <p>
              {t(
                "Retry to request a new session. If this persists, reconnect to the environment.",
                "重试将重新申请访问权限。如果仍然失败，请重新连接环境。",
              )}
            </p>
          ) : null}
          {running && current?.result === "unavailable" ? (
            <p>
              {t(
                "The app did not respond successfully. You can check and start it again.",
                "应用服务未正常响应，可检查并启动应用。",
              )}
            </p>
          ) : null}
          {openError || current?.result === "failed" ? (
            <p role="alert" className="max-w-md break-all text-destructive">
              {openError ?? current?.error}
            </p>
          ) : null}
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={preferStart ? "default" : "outline"}
              disabled={busy}
              onClick={() => void start()}
            >
              <PlayIcon className="size-3.5" />
              {busy
                ? t("Starting…", "正在启动…")
                : running
                  ? t("Check and start", "检查并启动")
                  : t("Start app", "启动应用")}
            </Button>
            {running ? (
              <Button
                type="button"
                size="sm"
                variant={preferStart ? "outline" : "default"}
                disabled={busy}
                onClick={retry}
              >
                <RefreshCwIcon className="size-3.5" />
                {t("Retry", "重试")}
              </Button>
            ) : null}
          </div>
        </div>
      ) : (
        <iframe
          ref={iframeRef}
          title={system.name}
          src={current.src}
          // oxlint-disable-next-line react/iframe-missing-sandbox -- same-origin reverse-proxied Golden App requires both scripts and same-origin fetch/postMessage
          sandbox="allow-same-origin allow-scripts allow-forms allow-downloads allow-popups"
          className="min-h-0 w-full flex-1 border-0 bg-background"
          data-botvis-embedded-app-iframe={system.slug}
        />
      )}
    </div>
  );
}
