import { useNavigate } from "@tanstack/react-router";
import { ArrowLeftRightIcon, InboxIcon, ShieldCheckIcon } from "lucide-react";

import { Button } from "~/components/ui/button";
import type { ExperimentalWebRightPanelSurfaceProps } from "~/product/WebFeature";

import {
  openBotvisHandoffModal,
  openBotvisTaskDrawer,
  useBotvisLiveSync,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { BotvisBrandMark } from "./BotvisBrandMark.tsx";
import { HandoffModal } from "./HandoffModal.tsx";
import { TaskDetailDrawer } from "./TaskDetailDrawer.tsx";

export function BotvisCoordinator() {
  useBotvisLiveSync();
  return null;
}

export function BotvisRightPanelSurface(props: ExperimentalWebRightPanelSurfaceProps) {
  const navigate = useNavigate();
  const { badges, sseStatus } = useBotvisLiveSync();
  const t = useBotvisText();
  const isRunning = badges.runningTasks > 0;

  return (
    <div className="flex h-full flex-col gap-3 p-3 text-xs text-foreground">
      <div className="flex items-center justify-between gap-2 border-b border-border pb-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <BotvisBrandMark running={isRunning} size="xs" />
          <span className="truncate font-semibold tracking-tight">
            {t("Botvis Control Plane", "Botvis 控制面板")}
          </span>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground">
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
          {sseStatus === "connected"
            ? t("Live", "实时")
            : sseStatus === "connecting"
              ? t("Syncing", "同步中")
              : t("Standby", "待机")}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-md border border-border bg-card p-2.5">
          <div className="text-[11px] text-muted-foreground">{t("Needs Action", "待处理")}</div>
          <div className="mt-1 font-mono text-base font-semibold tabular-nums">
            {badges.needsActionTasks}
          </div>
        </div>
        <div className="rounded-md border border-border bg-card p-2.5">
          <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            {badges.pendingApprovals > 0 ? (
              <span
                className="size-1.5 rounded-full bg-[var(--botvis-signal,#e54826)]"
                aria-hidden="true"
              />
            ) : null}
            {t("Approvals", "待审批")}
          </div>
          <div className="mt-1 font-mono text-base font-semibold tabular-nums">
            {badges.pendingApprovals}
          </div>
        </div>
      </div>

      <div className="space-y-1.5">
        <Button
          size="xs"
          variant="outline"
          className="w-full justify-start"
          onClick={() =>
            openBotvisHandoffModal({
              taskId: props.threadId,
              conversationId: props.threadId,
              defaultGoal: t(`Continue thread ${props.threadId}`, `继续会话 ${props.threadId}`),
            })
          }
        >
          <ArrowLeftRightIcon className="size-3.5" />
          {t("Hand off thread to another Agent", "将当前会话交接给其他 Agent")}
        </Button>
        <Button
          size="xs"
          variant="outline"
          className="w-full justify-start"
          onClick={() => openBotvisTaskDrawer(props.threadId)}
        >
          <InboxIcon className="size-3.5" />
          {t("Inspect Linked Task Drawer", "查看关联任务详情")}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          className="w-full justify-start"
          onClick={() => void navigate({ to: "/settings/$section", params: { section: "botvis" } })}
        >
          <ShieldCheckIcon className="size-3.5" />
          {t("Open Approvals & Audit", "打开审批与审计")}
        </Button>
      </div>

      <TaskDetailDrawer />
      <HandoffModal />
    </div>
  );
}
