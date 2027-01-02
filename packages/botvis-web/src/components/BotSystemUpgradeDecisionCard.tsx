import { useState } from "react";
import { GitBranchIcon, ShieldCheckIcon, SparklesIcon, UnlinkIcon } from "lucide-react";
import type {
  ManagedSystemUpgradeDecisionChoice,
  ManagedSystemUpgradeSession,
} from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { useBotvisText } from "../i18n.ts";

export interface BotSystemUpgradeDecisionCardProps {
  readonly session: ManagedSystemUpgradeSession;
  readonly busy?: boolean | undefined;
  readonly onResolve: (input: {
    readonly choice: ManagedSystemUpgradeDecisionChoice;
    readonly resolutions?: Record<string, string> | undefined;
    readonly detach?: boolean | undefined;
  }) => Promise<void> | void;
}

export function BotSystemUpgradeDecisionCard({
  session,
  busy = false,
  onResolve,
}: BotSystemUpgradeDecisionCardProps) {
  const t = useBotvisText();
  const conflictFiles = Array.from(new Set(session.conflicts.map((c) => c.file)));
  const [selectedSideByFile, setSelectedSideByFile] = useState<Record<string, "ours" | "theirs">>(
    () => Object.fromEntries(conflictFiles.map((f) => [f, "theirs"])),
  );
  const [showManualDiff, setShowManualDiff] = useState(false);

  return (
    <div
      className="space-y-2.5 rounded-xl border border-amber-500/45 bg-amber-500/8 p-3 text-xs"
      data-botvis-upgrade-decision-card={session.id}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-foreground">
          <GitBranchIcon className="size-3.5 text-amber-600 dark:text-amber-400" />
          <span>
            {t(
              `App Update Needs Your Choice (${session.fromVersion ?? "local"} → v${session.targetVersion})`,
              `应用更新有内容需要你选择（${session.fromVersion ?? "当前版本"} → v${session.targetVersion}）`,
            )}
          </span>
        </div>
        <Badge variant="outline" size="sm">
          {conflictFiles.length} {t("conflict file(s)", "个冲突文件")}
        </Badge>
      </div>

      <p className="text-[11px] leading-relaxed text-muted-foreground">
        {t(
          "Your running app is untouched and a backup was saved before updating. Choose how you want to proceed:",
          "当前运行中的版本不受影响，且已自动备份数据。请选择你希望的更新方式：",
        )}
      </p>

      {session.preUpgradeBackupId ? (
        <div className="flex items-center gap-1.5 text-[11px] text-emerald-700 dark:text-emerald-400">
          <ShieldCheckIcon className="size-3.5 shrink-0" />
          <span>
            {t(
              `Backup saved before updating: ${session.preUpgradeBackupId}`,
              `更新前数据已自动备份：${session.preUpgradeBackupId}`,
            )}
          </span>
        </div>
      ) : null}

      <div className="space-y-1.5">
        {session.conflicts.map((conflict) => (
          <div
            key={`${conflict.file}:${conflict.ours.slice(0, 32)}:${conflict.theirs.slice(0, 32)}`}
            className="rounded border border-border/70 bg-background/80 p-2 text-[11px]"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono font-medium text-foreground">{conflict.file}</span>
              {showManualDiff ? (
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="xs"
                    variant={selectedSideByFile[conflict.file] === "ours" ? "default" : "outline"}
                    onClick={() =>
                      setSelectedSideByFile((prev) => ({ ...prev, [conflict.file]: "ours" }))
                    }
                  >
                    {t("Keep Mine", "保留我的")}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant={selectedSideByFile[conflict.file] === "theirs" ? "default" : "outline"}
                    onClick={() =>
                      setSelectedSideByFile((prev) => ({ ...prev, [conflict.file]: "theirs" }))
                    }
                  >
                    {t("Use New Version", "使用新版")}
                  </Button>
                </div>
              ) : null}
            </div>
            <pre className="mt-1.5 max-h-28 overflow-auto rounded bg-muted/40 p-1.5 font-mono text-[10px] leading-snug text-foreground">
              {conflict.rawConflictText}
            </pre>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          size="xs"
          variant="default"
          disabled={busy}
          onClick={() => void onResolve({ choice: "ai_intent_replay" })}
        >
          <SparklesIcon className="size-3" />
          {t("A. Let AI Merge Automatically", "A. 让 AI 自动智能合并")}
        </Button>

        {showManualDiff ? (
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={busy}
            onClick={() =>
              void onResolve({
                choice: "manual_diff_resolve",
                resolutions: selectedSideByFile,
              })
            }
          >
            {t("Apply Choices & Verify", "应用所选方案并检查更新")}
          </Button>
        ) : (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => setShowManualDiff(true)}
          >
            {t("B. Choose File by File", "B. 逐项手动选择")}
          </Button>
        )}

        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => void onResolve({ choice: "defer_or_detach", detach: false })}
        >
          {t("C. Update Later", "C. 暂缓更新")}
        </Button>

        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => void onResolve({ choice: "defer_or_detach", detach: true })}
        >
          <UnlinkIcon className="size-3" />
          {t("Stop Store Updates", "停止接收更新")}
        </Button>
      </div>
    </div>
  );
}
