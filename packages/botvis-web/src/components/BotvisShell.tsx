import type { ReactNode } from "react";
import { WorkspaceBackButton } from "~/components/WorkspaceBackButton";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { FolderArchiveIcon } from "lucide-react";

import { Button } from "~/components/ui/button";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { SidebarInset } from "~/components/ui/sidebar";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { isElectron } from "~/env";
import { useSidebarAssetHubEnabled } from "~/sidebarViewMode/sidebarViewMode";

import {
  consumeBotvisChatReturnTarget,
  useBotvisLiveSync,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { BotvisAttentionDrawer } from "./BotvisAttentionDrawer.tsx";
import { BotvisBrandMark } from "./BotvisBrandMark.tsx";
import { BreathingStatusDot } from "./StatusBadges.tsx";
import { BotvisDocsHelpLink } from "./BotvisDocsHelpLink.tsx";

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
  const { sseStatus, badges } = useBotvisStore();
  const assetHubEnabled = useSidebarAssetHubEnabled();
  const t = useBotvisText();
  const isRunning = running ?? badges.runningTasks > 0;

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
            <div className="flex min-w-0 items-center gap-2.5 [-webkit-app-region:no-drag]">
              {section !== "hub" ? <WorkspaceBackButton onClick={goBack} /> : null}
              {leading}
              <BotvisBrandMark running={isRunning} size="sm" />
              <h1 className="truncate text-[13px] font-semibold tracking-tight text-foreground">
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
              <div className="flex shrink-0 items-center [-webkit-app-region:no-drag]">
                {center}
              </div>
            ) : null}

            <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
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

        <div
          className={
            flush
              ? "flex min-h-0 flex-1 flex-col overflow-hidden"
              : "min-h-0 flex-1 overflow-y-auto px-5 py-5 scrollbar-gutter-both"
          }
        >
          {children}
        </div>
      </div>

      <BotvisAttentionDrawer />
    </SidebarInset>
  );
}
