import { useState } from "react";
import {
  DatabaseIcon,
  LockIcon,
  PackageCheckIcon,
  ServerIcon,
  ShieldAlertIcon,
} from "lucide-react";
import type { BotPackPreviewResult } from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { useBotvisText } from "../i18n.ts";

export interface BotPackInstallConfirmCardProps {
  readonly preview: BotPackPreviewResult;
  readonly installing?: boolean | undefined;
  readonly onConfirmInstall: () => Promise<void> | void;
  readonly onCancel: () => void;
}

export function BotPackInstallConfirmCard({
  preview,
  installing = false,
  onConfirmInstall,
  onCancel,
}: BotPackInstallConfirmCardProps) {
  const t = useBotvisText();
  const [acknowledged, setAcknowledged] = useState(false);

  return (
    <div
      className="space-y-3 rounded-xl border border-amber-500/45 bg-amber-500/8 p-3 text-xs"
      data-botvis-pack-install-confirm-card=""
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2">
          <ShieldAlertIcon className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div>
            <div className="font-semibold text-foreground">
              {t(
                `Confirm Before Installing "${preview.manifest.name}"`,
                `安装前确认：「${preview.manifest.name}」`,
              )}
            </div>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              {t(
                `This app (v${preview.manifest.version}) includes ${preview.permissionSummary.systems.length} built-in local workspace(s). Confirm to install and start it automatically.`,
                `该应用（v${preview.manifest.version}）自带 ${preview.permissionSummary.systems.length} 个本地可视化界面，确认后将自动安装并启动，马上可用。`,
              )}
            </p>
          </div>
        </div>
        <Badge variant="outline" size="sm">
          v{preview.manifest.version}
        </Badge>
      </div>

      <div className="space-y-1.5 rounded-lg border border-border/70 bg-background/80 p-2.5 text-[11px]">
        <div className="flex items-center gap-1.5 font-medium text-foreground">
          <ServerIcon className="size-3.5 text-primary" />
          <span>
            {t(
              "Runs the app interface locally on your computer with automatic setup",
              "会在你的电脑本地运行应用界面，无需手动配置网络或端口",
            )}
          </span>
        </div>
        <div className="flex items-center gap-1.5 font-medium text-foreground">
          <DatabaseIcon className="size-3.5 text-primary" />
          <span>
            {t(
              "Creates a dedicated local data space isolated from your other apps",
              "会为该应用创建独立的数据存储空间，与其他应用互不干扰",
            )}
          </span>
        </div>
        <div className="flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400">
          <LockIcon className="size-3.5" />
          <span>
            {t(
              "Private to this device by default (not exposed on your local network)",
              "默认仅限本机访问，不对外公开，保障数据私密安全",
            )}
          </span>
        </div>
      </div>

      <div className="space-y-1">
        {preview.permissionSummary.systems.map((sys) => (
          <div
            key={sys.slug}
            className="flex flex-wrap items-center justify-between gap-1.5 rounded border border-border/60 bg-background/70 px-2 py-1 text-[11px]"
          >
            <div className="flex items-center gap-1.5">
              <span className="font-medium text-foreground">{sys.name}</span>
              <Badge variant="outline" size="sm">
                {sys.permissions.schemaName}
              </Badge>
            </div>
            <Badge variant="secondary" size="sm">
              {sys.distributionMode === "forkable_source"
                ? t("Customizable", "支持自定义修改")
                : t("Ready to Use", "开箱即用标准版")}
            </Badge>
          </div>
        ))}
      </div>

      <label className="flex cursor-pointer items-center gap-2 text-[11px] text-foreground">
        <input
          type="checkbox"
          checked={acknowledged}
          onChange={(e) => setAcknowledged(e.target.checked)}
        />
        <span>
          {t(
            "I understand and allow installing and running this app locally.",
            "我已了解以上说明，允许在本机安装并运行该应用。",
          )}
        </span>
      </label>

      <div className="flex items-center justify-end gap-1.5">
        <Button type="button" size="xs" variant="ghost" disabled={installing} onClick={onCancel}>
          {t("Cancel", "取消")}
        </Button>
        <Button
          type="button"
          size="xs"
          variant="default"
          disabled={!acknowledged || installing}
          onClick={() => void onConfirmInstall()}
        >
          <PackageCheckIcon className="size-3.5" />
          {installing
            ? t("Installing & Starting...", "安装并启动中...")
            : t("Install & Start", "确认安装并启动")}
        </Button>
      </div>
    </div>
  );
}
