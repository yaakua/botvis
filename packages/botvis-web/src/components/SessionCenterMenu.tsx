import {
  formatSessionCenterCountsSummary,
  resolveSessionCenterStatusBreakdownDisplay,
} from "@t3tools/client-runtime/state/session-center";
import { useGT } from "gt-react";
import { ChevronRightIcon, MessagesSquareIcon, MessageSquareTextIcon } from "lucide-react";
import { Fragment, memo } from "react";

import { SidebarCompactTooltip } from "~/adaptiveSidebar/adaptiveSidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

import { useBotvisText } from "../i18n.ts";
import { openSessionCenter, useSessionCenterState } from "./sessionCenterStore.ts";
import {
  SESSION_CENTER_STATUS_COUNT_TEXT_CLASS,
  SESSION_CENTER_TAB_BADGE_TONE_CLASS,
} from "./StatusBadges.tsx";
import { useSessionCenterModel } from "./useSessionCenterModel.ts";

export const SessionCenterMenu = memo(function SessionCenterMenu() {
  const gt = useGT();
  const t = useBotvisText();
  const { counts } = useSessionCenterModel();
  const { open } = useSessionCenterState();
  const breakdown = resolveSessionCenterStatusBreakdownDisplay(counts);
  const summary = breakdown ? formatSessionCenterCountsSummary(breakdown.counts, t) : null;

  return (
    <Tooltip disabled={!summary}>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-expanded={open}
            aria-description={summary ?? undefined}
            data-track="sidebar.botvis.session_center"
            onClick={() => openSessionCenter()}
            className="group mx-2 flex h-9 shrink-0 cursor-pointer items-center gap-2 rounded-lg bg-sidebar-row-hover/55 px-3 text-sm font-medium text-sidebar-foreground hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-expanded:bg-sidebar-row-hover"
          >
            <MessagesSquareIcon aria-hidden className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate text-left">{gt("Session Center")}</span>
            {breakdown ? (
              <span
                aria-hidden="true"
                data-testid="session-center-menu-count"
                data-badge-tone={breakdown.tone}
                data-attention={breakdown.counts.attentionCount}
                data-running={breakdown.counts.runningCount}
                data-unread={breakdown.counts.unreadCount}
                className="inline-flex shrink-0 items-center font-mono text-xs leading-none font-semibold tabular-nums"
              >
                {breakdown.segments.map((segment, index) => (
                  <Fragment key={segment.tone}>
                    {index > 0 ? (
                      <span className="mx-0.5 font-normal text-sidebar-muted-foreground/50">/</span>
                    ) : null}
                    <span
                      data-status-tone={segment.tone}
                      className={SESSION_CENTER_STATUS_COUNT_TEXT_CLASS[segment.tone]}
                    >
                      {segment.text}
                    </span>
                  </Fragment>
                ))}
              </span>
            ) : null}
            <ChevronRightIcon
              aria-hidden
              className="size-4 shrink-0 text-sidebar-muted-foreground group-aria-expanded:rotate-180"
            />
          </button>
        }
      />
      {summary ? <TooltipPopup side="right">{summary}</TooltipPopup> : null}
    </Tooltip>
  );
});

export const SessionCenterCompactButton = memo(function SessionCenterCompactButton() {
  const gt = useGT();
  const t = useBotvisText();
  const { counts } = useSessionCenterModel();
  const breakdown = resolveSessionCenterStatusBreakdownDisplay(counts);
  const summary = breakdown ? formatSessionCenterCountsSummary(breakdown.counts, t) : null;
  const label = gt("Session Center");
  const tooltipLabel = summary ? `${label} · ${summary}` : label;
  const compactCount = breakdown ? (breakdown.total > 99 ? "99+" : String(breakdown.total)) : null;

  return (
    <SidebarCompactTooltip label={tooltipLabel}>
      <button
        type="button"
        aria-label={summary ? `${label}, ${summary}` : label}
        data-testid="botvis-sidebar-compact-session-center"
        data-track="sidebar.botvis.session_center"
        onClick={() => openSessionCenter()}
        className="relative inline-flex h-8 w-full cursor-pointer items-center justify-center rounded-lg border border-sidebar-border/60 bg-sidebar-row-hover/35 text-sidebar-muted-foreground transition-[background-color,border-color,color,transform] duration-150 outline-none hover:border-sidebar-border hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:scale-95"
      >
        <MessageSquareTextIcon className="size-3.5" />
        {breakdown && compactCount ? (
          <span
            aria-hidden="true"
            data-testid="botvis-sidebar-compact-session-center-badge"
            data-badge-tone={breakdown.tone}
            className={cn(
              "pointer-events-none absolute -top-1 -right-1 z-10 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-1 font-mono text-[9px] leading-none font-semibold tabular-nums",
              SESSION_CENTER_TAB_BADGE_TONE_CLASS[breakdown.tone],
            )}
          >
            {compactCount}
          </span>
        ) : null}
      </button>
    </SidebarCompactTooltip>
  );
});
