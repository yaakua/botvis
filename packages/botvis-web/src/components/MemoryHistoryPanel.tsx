import { useEffect, useState } from "react";
import type { MemoryHistoryOptimizationStatus } from "@botvis/contracts";

import { Button } from "~/components/ui/button";

import { bumpBotvisEventVersion, useBotvisApi } from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";

export function MemoryHistoryPanel({
  history,
  onUpdate,
}: {
  readonly history: MemoryHistoryOptimizationStatus;
  readonly onUpdate: (result: MemoryHistoryOptimizationStatus) => void;
}) {
  const api = useBotvisApi();
  const t = useBotvisText();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const statusLabel = {
    pending: t("Pending", "等待中"),
    running: t("In progress", "整理中"),
    completed: t("Completed", "已完成"),
    failed: t("Failed", "整理失败"),
    rolled_back: t("Undone", "已撤销"),
  }[history.status];
  const canUndo =
    history.canRollback && (history.status === "completed" || history.status === "failed");

  const active = history.status === "pending" || history.status === "running";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- history runs in the background without emitting progress events
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let unchanged = 0;
    const refresh = async () => {
      const next = await api.getMemoryHistoryOptimization().catch(() => null);
      if (cancelled) return;
      if (next && (next.status !== history.status || next.scanned !== history.scanned)) {
        onUpdate(next);
        if (next.status !== "pending" && next.status !== "running") bumpBotvisEventVersion();
      } else if (++unchanged < 3) {
        timer = window.setTimeout(refresh, 5000);
      }
    };
    let timer = window.setTimeout(refresh, 5000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [active, api, history.status, history.scanned, onUpdate]);

  const update = async (action: "rollback" | "resume") => {
    setBusy(true);
    setError(null);
    try {
      const result = await api.updateMemoryHistoryOptimization(action);
      setConfirming(false);
      onUpdate(result);
      bumpBotvisEventVersion();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Could not update history", "更新历史整理状态失败"),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-1.5 rounded-xl border border-border bg-card px-3 py-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="font-medium">
          {t("Memories from past chats", "历史记忆整理")} · {statusLabel}
        </span>
        <span className="text-[11px] text-muted-foreground tabular-nums">
          {t(
            `${history.scanned} scanned · ${history.saved} saved · ${history.proposed} proposed · ${history.skipped} skipped`,
            `扫描 ${history.scanned} · 自动保存 ${history.saved} · 生成提案 ${history.proposed} · 跳过 ${history.skipped}`,
          )}
        </span>
        {!confirming && (
          <div className="ml-auto flex items-center gap-1.5">
            {active && (
              <Button size="xs" variant="ghost" onClick={() => bumpBotvisEventVersion()}>
                {t("Refresh status", "刷新状态")}
              </Button>
            )}
            {history.status === "failed" && (
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void update("resume")}
              >
                {t("Retry", "重试")}
              </Button>
            )}
            {canUndo && (
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => setConfirming(true)}
              >
                {t("Undo import", "撤销整理")}
              </Button>
            )}
          </div>
        )}
      </div>
      {confirming && canUndo && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="mr-auto text-muted-foreground">
            {t(
              "Remove untouched memories and pending proposals from this import? Reviewed or edited entries will stay.",
              "移除本次整理中未经修改的自动记忆和待确认提案？已审核或修改的内容会保留。",
            )}
          </p>
          <Button size="xs" variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>
            {t("Cancel", "取消")}
          </Button>
          <Button
            size="xs"
            variant="destructive-outline"
            disabled={busy}
            onClick={() => void update("rollback")}
          >
            {t("Confirm undo", "确认撤销")}
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-destructive-foreground">
          {error}
        </p>
      )}
    </section>
  );
}
