import { memo } from "react";

import { observeVisibleAnimation } from "~/lib/visibleAnimation";

import { useBotvisText } from "../i18n.ts";
import { openSessionCenter, useSessionCenterState } from "./sessionCenterStore.ts";
import { BreathingStatusDot } from "./StatusBadges.tsx";
import { useSessionCenterModel } from "./useSessionCenterModel.ts";

/**
 * Single compact row of non-zero dynamic reminders (`待我处理` / `运行中` / `未读`).
 * Zero items are hidden; when all three are zero the row collapses cleanly while the
 * permanent Session Center icon in the toolbar remains visible.
 */
export const SessionCenterStatusStrip = memo(function SessionCenterStatusStrip({
  compact = false,
}: {
  readonly compact?: boolean | undefined;
}) {
  const t = useBotvisText();
  const { counts } = useSessionCenterModel();
  const panelState = useSessionCenterState();

  if (compact) return null;

  const hasAny = counts.attentionCount > 0 || counts.runningCount > 0 || counts.unreadCount > 0;
  if (!hasAny) {
    return null;
  }

  return (
    <div
      data-botvis-session-center-strip=""
      className="flex flex-wrap items-center gap-1.5 px-2.5 pt-0.5 pb-1.5"
    >
      {counts.attentionCount > 0 ? (
        <button
          type="button"
          data-testid="session-center-pill-attention"
          data-active={
            panelState.open && panelState.statusFilter === "attention" ? "true" : undefined
          }
          onClick={() =>
            openSessionCenter({
              statusFilter: "attention",
              fromReminder: true,
            })
          }
          className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] leading-none font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            panelState.open && panelState.statusFilter === "attention"
              ? "bg-amber-500 text-white"
              : "bg-amber-500/12 text-amber-800 hover:bg-amber-500/20 dark:bg-amber-500/18 dark:text-amber-200 dark:hover:bg-amber-500/28"
          }`}
        >
          <span
            aria-hidden="true"
            className={`size-1.5 shrink-0 rounded-full ${
              panelState.open && panelState.statusFilter === "attention"
                ? "bg-white"
                : "bg-amber-500"
            }`}
          />
          <span className="tabular-nums">
            {t(`Needs action ${counts.attentionCount}`, `待我处理 ${counts.attentionCount}`)}
          </span>
        </button>
      ) : null}

      {counts.runningCount > 0 ? (
        <button
          ref={observeVisibleAnimation}
          data-visible-animation=""
          type="button"
          data-testid="session-center-pill-running"
          data-active={
            panelState.open && panelState.statusFilter === "running" ? "true" : undefined
          }
          onClick={() =>
            openSessionCenter({
              statusFilter: "running",
              fromReminder: true,
            })
          }
          className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] leading-none font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            panelState.open && panelState.statusFilter === "running"
              ? "bg-sky-600 text-white dark:bg-sky-500"
              : "bg-sky-500/12 text-sky-800 ring-1 ring-inset ring-sky-500/20 hover:bg-sky-500/20 motion-safe:animate-status-breathe dark:bg-sky-400/15 dark:text-sky-200 dark:ring-sky-400/25 dark:hover:bg-sky-500/28"
          }`}
        >
          <BreathingStatusDot
            observe={false}
            className="size-1.5"
            dotClassName={
              panelState.open && panelState.statusFilter === "running" ? "bg-white" : "bg-sky-500"
            }
            haloClassName={
              panelState.open && panelState.statusFilter === "running"
                ? "bg-white/45"
                : "bg-sky-500/45"
            }
          />
          <span className="tabular-nums">
            {t(`Running ${counts.runningCount}`, `处理中 ${counts.runningCount}`)}
          </span>
        </button>
      ) : null}

      {counts.unreadCount > 0 ? (
        <button
          type="button"
          data-testid="session-center-pill-unread"
          data-active={panelState.open && panelState.statusFilter === "unread" ? "true" : undefined}
          onClick={() =>
            openSessionCenter({
              statusFilter: "unread",
              fromReminder: true,
            })
          }
          className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] leading-none font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            panelState.open && panelState.statusFilter === "unread"
              ? "bg-emerald-600 text-white dark:bg-emerald-500"
              : "bg-emerald-500/12 text-emerald-800 hover:bg-emerald-500/20 dark:bg-emerald-500/18 dark:text-emerald-200 dark:hover:bg-emerald-500/28"
          }`}
        >
          <span
            aria-hidden="true"
            className={`size-1.5 shrink-0 rounded-full ${
              panelState.open && panelState.statusFilter === "unread"
                ? "bg-white"
                : "bg-emerald-500"
            }`}
          />
          <span className="tabular-nums">
            {t(`Unread ${counts.unreadCount}`, `未读 ${counts.unreadCount}`)}
          </span>
        </button>
      ) : null}
    </div>
  );
});
