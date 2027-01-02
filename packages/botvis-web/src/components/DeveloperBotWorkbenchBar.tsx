import { useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { SandboxEnvironmentMode } from "@botvis/contracts";
import { resolveDeveloperAppForBot } from "@t3tools/client-runtime/developer-center";
import {
  AlertCircleIcon,
  BarChart3Icon,
  ExternalLinkIcon,
  FlaskConicalIcon,
  PlayIcon,
  RefreshCwIcon,
  UploadCloudIcon,
  WrenchIcon,
} from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";

import type { BotRosterItem } from "../api.ts";
import { useBotvisApi } from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { openExternalUrl } from "../openExternalUrl.ts";
import { buildStartSandboxInput } from "../views/developerCenter.logic.ts";
import { useDeveloperAppsDirectory } from "./useDeveloperAppsDirectory.ts";

export interface DeveloperBotWorkbenchBarProps {
  readonly activeBot: BotRosterItem;
  readonly allBots: ReadonlyArray<BotRosterItem>;
  readonly onTriggerPublishPrompt: (promptText: string) => void;
}

export function DeveloperBotWorkbenchBar({
  activeBot,
  allBots,
  onTriggerPublishPrompt,
}: DeveloperBotWorkbenchBarProps) {
  const api = useBotvisApi();
  const navigate = useNavigate();
  const t = useBotvisText();
  const devDirectory = useDeveloperAppsDirectory(allBots);

  const devApp = useMemo(
    () =>
      devDirectory.tree.visible
        ? resolveDeveloperAppForBot({ botId: activeBot.id, tree: devDirectory.tree })
        : null,
    [activeBot.id, devDirectory.tree],
  );

  const runningSandbox = useMemo(
    () => devDirectory.tree.testSandboxes.find((sbx) => sbx.status === "running") ?? null,
    [devDirectory.tree.testSandboxes],
  );

  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [launchOpen, setLaunchOpen] = useState(false);
  const [launchMode, setLaunchMode] = useState<SandboxEnvironmentMode>("persistent");
  const [launchInheritHostMcp, setLaunchInheritHostMcp] = useState(true);
  const [launchAutoSideload, setLaunchAutoSideload] = useState(true);

  if (!devApp) return null;

  const handleHotReloadAndOpen = async () => {
    if (!runningSandbox || busy) return;
    setBusy("sideload");
    setError(null);
    setNotice(null);
    try {
      const res = await api.sideloadDeveloperSandboxApp(runningSandbox.id, {
        slug: devApp.slug,
        ...(devApp.workspace?.linkedBotIds.length
          ? { botIds: devApp.workspace.linkedBotIds }
          : { botIds: [activeBot.id] }),
      });
      await devDirectory.refresh();
      setNotice(
        t(
          `Hot-updated DEV v${res.devBuildVersion} to "${runningSandbox.label}".`,
          `已热更新开发版 v${res.devBuildVersion} 至「${runningSandbox.label}」。`,
        ),
      );
      const { url } = await api.issueDeveloperSandboxOpenUrl(runningSandbox.id);
      await openExternalUrl(url);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t("Failed to hot-reload DEV build", "热更新开发版失败"),
      );
    } finally {
      setBusy(null);
    }
  };

  const handleStartSandbox = async () => {
    if (busy) return;
    setBusy("launch");
    setError(null);
    setNotice(null);
    try {
      const input = buildStartSandboxInput({
        mode: launchMode,
        inheritHostMcp: launchInheritHostMcp,
        autoSideload: launchAutoSideload,
        slug: devApp.slug,
      });
      const started = await api.startDeveloperSandbox(input);
      setLaunchOpen(false);
      await devDirectory.refresh();
      setNotice(
        t(`Test environment "${started.label}" started.`, `测试环境「${started.label}」已启动。`),
      );
      if (started.status === "running") {
        const { url } = await api.issueDeveloperSandboxOpenUrl(started.id);
        await openExternalUrl(url);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t("Failed to launch test environment", "启动测试环境失败"),
      );
    } finally {
      setBusy(null);
    }
  };

  const handlePublishWithAi = () => {
    onTriggerPublishPrompt(
      t(
        `/publish-bot Prepare a new Store release for "${devApp.name}" (${devApp.slug}, current v${devApp.latestVersion ?? "1.0.0"}): sync workspace, run clean bundle & secret check, summarize changes, and let me confirm submission.`,
        `/publish-bot 请帮我为「${devApp.name}」（${devApp.slug}，当前 v${devApp.latestVersion ?? "1.0.0"}）准备新版本上架发布：同步源码工作区、执行脱敏与纯净打包预检、汇总本次改动并由我确认后提交。`,
      ),
    );
  };

  return (
    <>
      <div
        data-botvis-dev-workbench-bar=""
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-primary/20 bg-primary/[0.045] px-3 py-1.5 text-xs"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Badge
            variant="outline"
            size="sm"
            className="border-amber-500/40 bg-amber-500/12 text-amber-800 dark:text-amber-200"
          >
            <WrenchIcon className="size-3" />
            <span>{t("Development", "开发环境")}</span>
          </Badge>
          <span className="truncate font-mono text-[11px] text-foreground">
            {devApp.slug}
            {devApp.latestVersion ? ` · v${devApp.latestVersion}` : ""}
          </span>
          {devApp.dirtyFileCount > 0 ? (
            <Badge variant="secondary" size="sm">
              {t(`${devApp.dirtyFileCount} changed`, `${devApp.dirtyFileCount} 处改动`)}
            </Badge>
          ) : null}
          {notice ? (
            <span className="truncate text-[11px] text-emerald-700 dark:text-emerald-300">
              · {notice}
            </span>
          ) : null}
          {error ? (
            <span className="inline-flex items-center gap-1 truncate text-[11px] text-destructive">
              <AlertCircleIcon className="size-3 shrink-0" />
              {error}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {runningSandbox ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void handleHotReloadAndOpen()}
            >
              {busy === "sideload" ? (
                <RefreshCwIcon className="size-3 animate-spin" />
              ) : (
                <PlayIcon className="size-3" />
              )}
              <span>{t("Hot-Reload & Test", "热更新并验证")}</span>
              <ExternalLinkIcon className="size-2.5 opacity-70" />
            </Button>
          ) : null}

          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={busy !== null}
            onClick={() => {
              setError(null);
              setLaunchMode("persistent");
              setLaunchInheritHostMcp(true);
              setLaunchAutoSideload(true);
              setLaunchOpen(true);
            }}
          >
            <FlaskConicalIcon className="size-3" />
            <span>
              {runningSandbox ? t("New Test Env", "新建测试环境") : t("Test Env", "测试验证")}
            </span>
          </Button>

          <Button
            type="button"
            size="xs"
            variant="default"
            disabled={busy !== null}
            onClick={handlePublishWithAi}
          >
            <UploadCloudIcon className="size-3" />
            <span>{t("Publish Update", "上架/发新版")}</span>
          </Button>

          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => {
              void navigate({
                to: "/$",
                params: { _splat: "developer-center" },
                ...(devApp.listingId ? { state: { developerListingId: devApp.listingId } } : {}),
              });
            }}
          >
            <BarChart3Icon className="size-3" />
            <span className="hidden sm:inline">{t("Developer Center", "开发者中心")}</span>
          </Button>
        </div>
      </div>

      <Dialog open={launchOpen} onOpenChange={setLaunchOpen}>
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {t(
                `Verify "${devApp.name}" in Test Environment`,
                `在测试环境中验证「${devApp.name}」`,
              )}
            </DialogTitle>
            <DialogDescription>
              {t(
                "Launch an isolated sandbox to verify both your local DEV build and the live Store version side-by-side without touching host data.",
                "启动完全物理隔离的测试环境，支持同时对比本机开发版（DEV）与商店线上正式版，绝不污染宿主机主环境数据。",
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel className="space-y-3 text-xs">
            <div className="space-y-2">
              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-muted/20 p-3 hover:bg-muted/40">
                <input
                  type="radio"
                  name="chat-sandbox-mode"
                  value="persistent"
                  checked={launchMode === "persistent"}
                  onChange={() => setLaunchMode("persistent")}
                  className="mt-0.5"
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <span className="font-semibold text-foreground">
                    {t("Persistent Test Environment", "复用已有测试环境")}
                  </span>
                  <p className="text-[11px] text-muted-foreground">
                    {t(
                      "Keeps login session and test config across restarts for fast DEV iteration.",
                      "保留登录态与测试配置，适合修改后快速回归验证。",
                    )}
                  </p>
                </div>
              </label>

              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-muted/20 p-3 hover:bg-muted/40">
                <input
                  type="radio"
                  name="chat-sandbox-mode"
                  value="fresh"
                  checked={launchMode === "fresh"}
                  onChange={() => setLaunchMode("fresh")}
                  className="mt-0.5"
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <span className="font-semibold text-foreground">
                    {t("Fresh Clean Environment", "全新空白环境（模拟新用户线上安装）")}
                  </span>
                  <p className="text-[11px] text-muted-foreground">
                    {t(
                      "Zero login or history. Sign in with a test account to verify real Store install and first-run flow.",
                      "零登录、零历史记录起步，可用测试小号走通真实用户商店安装与首跑流程。",
                    )}
                  </p>
                </div>
              </label>
            </div>

            <div className="space-y-2 border-t border-border/70 pt-2.5">
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  checked={launchInheritHostMcp}
                  onChange={(event) => setLaunchInheritHostMcp(event.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  {t(
                    "Reuse host MCP capabilities (read-only)",
                    "复用宿主机 MCP 能力（只读继承，不改动主环境配置）",
                  )}
                </span>
              </label>

              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  checked={launchAutoSideload}
                  onChange={(event) => setLaunchAutoSideload(event.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  {t(
                    `Auto-sideload "${devApp.name}" DEV build after startup`,
                    `启动后自动侧载「${devApp.name}」开发版（带 DEV 角标）`,
                  )}
                </span>
              </label>
            </div>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button size="sm" variant="outline" />}>
              {t("Cancel", "取消")}
            </DialogClose>
            <Button size="sm" disabled={busy !== null} onClick={() => void handleStartSandbox()}>
              {busy === "launch" ? (
                <RefreshCwIcon className="size-3.5 animate-spin" />
              ) : (
                <FlaskConicalIcon className="size-3.5" />
              )}
              <span>
                {busy === "launch"
                  ? t("Starting...", "启动中...")
                  : t("Launch & Open", "启动并打开")}
              </span>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
