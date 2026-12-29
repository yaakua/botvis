import { type ReactNode, useEffect, useState } from "react";
import { WorkspaceBackButton } from "~/components/WorkspaceBackButton";
import { useNavigate, useRouter } from "@tanstack/react-router";
import type { SandboxRuntimeBannerInfo } from "@botvis/contracts";
import { FlaskConicalIcon, FolderArchiveIcon } from "lucide-react";

import { Button } from "~/components/ui/button";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { SidebarInset } from "~/components/ui/sidebar";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { isElectron } from "~/env";
import { useSidebarAssetHubEnabled } from "~/sidebarViewMode/sidebarViewMode";

import {
  consumeBotvisChatReturnTarget,
  useBotvisApi,
  useBotvisLiveSync,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { BotvisAttentionDrawer } from "./BotvisAttentionDrawer.tsx";
import { BotvisBrandMark } from "./BotvisBrandMark.tsx";
import { BreathingStatusDot } from "./StatusBadges.tsx";
import { BotvisDocsHelpLink } from "./BotvisDocsHelpLink.tsx";

const sandboxInfoCache = new WeakMap<object, Promise<SandboxRuntimeBannerInfo | null>>();

function fetchSandboxRuntimeInfoOnce(
  api: ReturnType<typeof useBotvisApi>,
): Promise<SandboxRuntimeBannerInfo | null> {
  if (typeof api.getSandboxRuntimeInfo !== "function") {
    return Promise.resolve(null);
  }
  const existing = sandboxInfoCache.get(api);
  if (existing) return existing;
  const promise = api.getSandboxRuntimeInfo().catch(() => null);
  sandboxInfoCache.set(api, promise);
  return promise;
}

export type BotvisSectionId =
  | "hub"
  | "sessions"
  | "assets"
  | "bot-store"
  | "developer-center"
  | "connectors"
  | "inbox"
  | "feedback"
  | "portfolio"
  | "schedules"
  | "approvals"
  | "vault"
  | "asset-hub"
  | "ontology";

export function BotvisShell({
  section,
  title,
  running,
  onBack,
  leading,
  center,
  actions,
  customHeader,
  flush = false,
  children,
}: {
  readonly section: BotvisSectionId;
  readonly title: string;
  readonly running?: boolean | undefined;
  readonly onBack?: (() => void) | undefined;
  readonly leading?: ReactNode;
  readonly center?: ReactNode;
  readonly actions?: ReactNode;
  readonly customHeader?: ReactNode;
  readonly flush?: boolean | undefined;
  readonly children: ReactNode;
}) {
  const navigate = useNavigate();
  const router = useRouter();
  const goBack = () => {
    if (onBack) return onBack();
    if (router.history.canGoBack()) {
      router.history.back();
      return;
    }
    if (section === "inbox" || section === "schedules") consumeBotvisChatReturnTarget();
    void navigate({ to: "/$", params: { _splat: "botvis" }, replace: true });
  };
  useBotvisLiveSync();
  const api = useBotvisApi();
  const { sseStatus, badges } = useBotvisStore();
  const assetHubEnabled = useSidebarAssetHubEnabled();
  const t = useBotvisText();
  const isRunning = running ?? badges.runningTasks > 0;
  const [sandboxInfo, setSandboxInfo] = useState<SandboxRuntimeBannerInfo | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches sandbox runtime banner info once per API client instance
  useEffect(() => {
    let cancelled = false;
    void fetchSandboxRuntimeInfoOnce(api).then((info) => {
      if (!cancelled) setSandboxInfo(info);
    });
    return () => {
      cancelled = true;
    };
  }, [api]);

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none bg-background text-foreground isolate">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {customHeader ? (
          <WorkspacePageHeader
            electron={isElectron}
            className="not-wco:[--workspace-topbar-height:46px] justify-between gap-2 border-b border-border bg-background"
          >
            {customHeader}
          </WorkspacePageHeader>
        ) : (
          <WorkspacePageHeader
            electron={isElectron}
            className="not-wco:[--workspace-topbar-height:48px] @container justify-between gap-2 border-b border-border bg-background"
          >
            <div className="flex min-w-0 flex-1 items-center gap-2 [-webkit-app-region:no-drag]">
              {section !== "hub" ? <WorkspaceBackButton onClick={goBack} /> : null}
              {leading}
              <BotvisBrandMark running={isRunning} size="sm" />
              <h1 className="min-w-0 truncate text-[13px] font-semibold tracking-tight text-foreground">
                {title}
              </h1>

              <span className="hidden @3xl:inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                <span
                  className={
                    sseStatus === "connected"
                      ? "size-1.5 rounded-full bg-emerald-500"
                      : sseStatus === "connecting"
                        ? "size-1.5 rounded-full bg-amber-500"
                        : "size-1.5 rounded-full bg-muted-foreground/45"
                  }
                  aria-hidden="true"
                />
                <span className="hidden md:inline">
                  {sseStatus === "connected"
                    ? t("Live", "实时连接")
                    : sseStatus === "connecting"
                      ? t("Syncing", "同步中")
                      : t("Standby", "待机")}
                </span>
              </span>

              {isRunning ? (
                <span
                  ref={observeVisibleAnimation}
                  data-visible-animation=""
                  className="hidden @4xl:inline-flex shrink-0 items-center gap-1.5 border-l border-border pl-2.5 font-mono text-[11px] tabular-nums text-muted-foreground motion-safe:animate-status-breathe"
                >
                  <BreathingStatusDot
                    observe={false}
                    className="size-1.5"
                    dotClassName="bg-sky-500"
                    haloClassName="bg-sky-500/45"
                  />
                  <span>
                    {badges.runningTasks > 0
                      ? t(`${badges.runningTasks} running`, `${badges.runningTasks} 处理中`)
                      : t("Running", "处理中")}
                  </span>
                </span>
              ) : null}
            </div>

            {center ? (
              <div className="hidden @4xl:flex shrink-0 items-center [-webkit-app-region:no-drag]">
                {center}
              </div>
            ) : null}

            <div className="flex min-w-0 max-w-[58%] @md:max-w-none shrink-0 items-center gap-1.5 overflow-x-auto no-scrollbar [-webkit-app-region:no-drag]">
              {actions}
              <BotvisDocsHelpLink
                topic={
                  section === "sessions" ||
                  section === "assets" ||
                  section === "bot-store" ||
                  section === "developer-center" ||
                  section === "connectors"
                    ? "hub"
                    : section === "feedback"
                      ? "faq"
                      : section
                }
              />
              {assetHubEnabled &&
              section !== "asset-hub" &&
              section !== "assets" &&
              section !== "hub" ? (
                <Button
                  aria-label={t("Data Hub", "数据中心")}
                  title={t("Data Hub", "数据中心")}
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    void navigate({ to: "/$", params: { _splat: "assets" } });
                  }}
                >
                  <FolderArchiveIcon className="size-3.5" />
                  <span className="hidden @md:inline">{t("Data Hub", "数据中心")}</span>
                </Button>
              ) : null}
            </div>
          </WorkspacePageHeader>
        )}

        {sandboxInfo?.isSandbox ? (
          <div
            data-testid="sandbox-runtime-banner"
            className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-500/35 bg-amber-500/12 px-4 py-1.5 text-xs text-amber-950 dark:text-amber-100"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 font-semibold">
                <FlaskConicalIcon className="size-3.5 text-amber-600 dark:text-amber-400" />
                <span>{t("Verification Sandbox", "验证沙盒环境")}</span>
              </span>
              <span className="inline-flex items-center rounded-md border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-medium">
                {sandboxInfo.mode === "fresh"
                  ? t("Fresh", "全新模式")
                  : t("Persistent", "复用模式")}
              </span>
              <span className="inline-flex items-center rounded-md border border-emerald-500/35 bg-emerald-500/12 px-2 py-0.5 text-[10.5px] font-medium text-emerald-800 dark:text-emerald-200">
                {sandboxInfo.assetHubPort
                  ? t(
                      `Data Hub Isolated · Port ${sandboxInfo.assetHubPort}`,
                      `数据中心已隔离 · Port ${sandboxInfo.assetHubPort}`,
                    )
                  : t("Data Hub Isolated", "数据中心已隔离")}
              </span>
              <span
                className={
                  sandboxInfo.inheritHostMcp
                    ? "inline-flex items-center rounded-md border border-sky-500/35 bg-sky-500/12 px-2 py-0.5 text-[10.5px] font-medium text-sky-800 dark:text-sky-200"
                    : "inline-flex items-center rounded-md border border-border bg-muted/70 px-2 py-0.5 text-[10.5px] font-medium text-muted-foreground"
                }
              >
                {sandboxInfo.inheritHostMcp
                  ? t("Host MCP Read-Only", "宿主 MCP 只读复用")
                  : t("No Host MCP Inherited", "未继承宿主 MCP")}
              </span>
            </div>
            {sandboxInfo.profileId ? (
              <span className="font-mono text-[10.5px] opacity-75">{sandboxInfo.profileId}</span>
            ) : null}
          </div>
        ) : null}

        <div
          className={
            flush
              ? "flex min-h-0 flex-1 flex-col overflow-hidden"
              : "min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6 sm:py-6 scrollbar-gutter-both"
          }
        >
          {children}
        </div>
      </div>

      <BotvisAttentionDrawer />
    </SidebarInset>
  );
}
